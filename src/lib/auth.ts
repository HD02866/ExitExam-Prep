import { betterAuth, type BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { username } from 'better-auth/plugins/username';
import { eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import * as mysqlSchema from '@/db/schema/mysql/index';
import {
  checkLoginRateLimit,
  clearFailedLoginAttempts,
  recordFailedLoginAttempt,
} from '@/lib/auth-rate-limit';
import { validatePasswordStrength } from '@/lib/password-policy';
import {
  getAllowedOrigins,
  getTrustedClientIp,
  isConfiguredHttpsOrigin,
} from '@/lib/request-security';
import {
  getInactivityTimeoutMs,
  SESSION_COOKIE_NAMES,
  stripSessionCookiePersistence,
  validateAndMaybeTouchSession,
} from '@/lib/session-security';

if (typeof window !== 'undefined') {
  throw new Error('Server auth module cannot be imported in client components.');
}

const appBaseUrl =
  process.env.BETTER_AUTH_URL ||
  process.env.NEXT_PUBLIC_APP_URL ||
  'http://localhost:3000';

const trustedOrigins = Array.from(getAllowedOrigins(appBaseUrl));
const isHttpsOrigin = isConfiguredHttpsOrigin();

/**
 * Idempotently ensures a newly registered Better Auth user has an authoritative
 * profile defaulting strictly to role = 'student' and accountStatus = 'active'.
 */
async function ensureDefaultStudentProfile(userId: string, name: string, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  await mysqlDb
    .insert(mysqlSchema.profiles)
    .values({
      id: userId,
      fullName: name.trim() || normalizedEmail,
      email: normalizedEmail,
      role: 'student',
      accountStatus: 'active',
      departmentId: null,
    })
    .onDuplicateKeyUpdate({
      set: { updatedAt: new Date() },
    });
}

function getRequestHeadersFromCtx(ctx: {
  headers?: Headers | null;
  request?: Request | null;
}): Headers | null {
  if (ctx.headers instanceof Headers) return ctx.headers;
  if (ctx.request?.headers instanceof Headers) return ctx.request.headers;
  return null;
}

function extractSignInIdentifier(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const raw =
    typeof record.email === 'string'
      ? record.email
      : typeof record.username === 'string'
        ? record.username
        : null;
  return raw ? raw.trim().toLowerCase() : null;
}

function expireSessionCookiesOnHeaders(responseHeaders: Headers | undefined, useSecure: boolean) {
  if (!responseHeaders) return;
  const secureAttr = useSecure ? '; Secure' : '';
  const cookieNames = useSecure
    ? ['__Secure-exitexam.session_token', 'exitexam.session_token']
    : ['exitexam.session_token'];

  for (const name of cookieNames) {
    responseHeaders.append(
      'set-cookie',
      `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureAttr}`
    );
  }
}

/**
 * Enforces:
 * 1. Non-persistent session cookies (never emits Max-Age/Expires on issued cookies).
 * 2. Login rate limits & rememberMe=false on direct Better Auth sign-in endpoints.
 * 3. Password policy on Better Auth password endpoints.
 * 4. Authoritative role-based inactivity & accountStatus validation on /get-session
 *    without ever extending session deadlines on passive polling.
 */
function sessionSecurityPlugin(): BetterAuthPlugin {
  return {
    id: 'exitexam-session-security',
    hooks: {
      before: [
        {
          matcher(ctx) {
            return ctx.path?.startsWith('/sign-in') ?? false;
          },
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.body && typeof ctx.body === 'object') {
              (ctx.body as Record<string, unknown>).rememberMe = false;
            }
            const hdrs = getRequestHeadersFromCtx(ctx);
            const ipAddress = hdrs ? getTrustedClientIp(hdrs) : null;
            const identifier = extractSignInIdentifier(ctx.body);
            const limit = checkLoginRateLimit({ identifier, ipAddress });
            if (!limit.allowed) {
              throw new APIError('TOO_MANY_REQUESTS', {
                message:
                  limit.error ||
                  'Too many failed sign-in attempts. Please wait a few minutes before trying again.',
              });
            }
          }),
        },
        {
          matcher(ctx) {
            return (
              ctx.path === '/change-password' ||
              ctx.path === '/list-sessions' ||
              ctx.path === '/revoke-session' ||
              ctx.path === '/revoke-sessions' ||
              ctx.path === '/revoke-other-sessions'
            );
          },
          handler: createAuthMiddleware(async (ctx) => {
            const cookieName = ctx.context.authCookies.sessionToken.name;
            const signedToken = await ctx.getSignedCookie(
              cookieName,
              ctx.context.secret
            );
            if (!signedToken) {
              throw new APIError('UNAUTHORIZED', {
                message: 'Authentication required.',
              });
            }

            const [sessRow] = await mysqlDb
              .select({
                id: mysqlSchema.session.id,
                userId: mysqlSchema.session.userId,
              })
              .from(mysqlSchema.session)
              .where(eq(mysqlSchema.session.token, signedToken))
              .limit(1);

            if (!sessRow) {
              expireSessionCookiesOnHeaders(
                ctx.context.responseHeaders,
                Boolean(process.env.NODE_ENV === 'production' && isHttpsOrigin)
              );
              throw new APIError('UNAUTHORIZED', {
                message: 'Session expired or invalid.',
              });
            }

            const validation = await validateAndMaybeTouchSession({
              sessionId: sessRow.id,
              userId: sessRow.userId,
              touchActivity: false,
            });

            if (!validation.valid) {
              expireSessionCookiesOnHeaders(
                ctx.context.responseHeaders,
                Boolean(process.env.NODE_ENV === 'production' && isHttpsOrigin)
              );
              throw new APIError('UNAUTHORIZED', {
                message: 'Session expired or unauthorized.',
              });
            }

            if (
              ctx.path === '/change-password' &&
              ctx.body &&
              typeof ctx.body === 'object'
            ) {
              const record = ctx.body as Record<string, unknown>;
              const nextPw =
                typeof record.newPassword === 'string' ? record.newPassword : '';
              if (nextPw) {
                const check = validatePasswordStrength(nextPw, {
                  role: validation.role,
                  label: 'New password',
                });
                if (!check.valid) {
                  throw new APIError('BAD_REQUEST', {
                    message:
                      check.error || 'Password does not meet security requirements.',
                  });
                }
              }
              record.revokeOtherSessions = true;
            }
          }),
        },
      ],
      after: [
        {
          matcher(ctx) {
            return (
              ctx.path === '/sign-in/email' || ctx.path === '/sign-in/username'
            );
          },
          handler: createAuthMiddleware(async (ctx) => {
            const isDirectHttpRoute = '_flag' in ctx && ctx._flag === 'router';
            if (!isDirectHttpRoute) {
              return;
            }
            const hdrs = getRequestHeadersFromCtx(ctx);
            const ipAddress = hdrs ? getTrustedClientIp(hdrs) : null;
            const identifier = extractSignInIdentifier(ctx.body);
            const returned = ctx.context.returned;
            const succeeded =
              Boolean(ctx.context.newSession?.session?.id) && !(returned instanceof Error);

            if (succeeded) {
              clearFailedLoginAttempts({ identifier });
            } else if (
              returned instanceof APIError &&
              returned.statusCode !== 429
            ) {
              recordFailedLoginAttempt({ identifier, ipAddress });
            }
          }),
        },
        {
          matcher(ctx) {
            return ctx.path === '/get-session';
          },
          handler: createAuthMiddleware(async (ctx) => {
            const activeSession = ctx.context.session;
            if (!activeSession?.session?.id || !activeSession?.user?.id) {
              return;
            }

            const validation = await validateAndMaybeTouchSession({
              sessionId: activeSession.session.id,
              userId: activeSession.user.id,
              touchActivity: false,
            });

            if (!validation.valid) {
              ctx.context.session = null;
              expireSessionCookiesOnHeaders(
                ctx.context.responseHeaders,
                Boolean(process.env.NODE_ENV === 'production' && isHttpsOrigin)
              );
              return ctx.json(null);
            }
          }),
        },
        {
          matcher() {
            return true;
          },
          handler: createAuthMiddleware(async (ctx) => {
            const hdrs = ctx.context.responseHeaders;
            if (!(hdrs instanceof Headers)) return;
            const setCookies =
              typeof hdrs.getSetCookie === 'function'
                ? hdrs.getSetCookie()
                : hdrs.get('set-cookie')
                  ? [hdrs.get('set-cookie') as string]
                  : [];
            if (setCookies.length === 0) return;

            const updated = setCookies.map((entry) =>
              SESSION_COOKIE_NAMES.some((name) => entry.includes(`${name}=`))
                ? stripSessionCookiePersistence(entry)
                : entry
            );
            hdrs.delete('set-cookie');
            for (const entry of updated) {
              hdrs.append('set-cookie', entry);
            }
          }),
        },
      ],
    },
  };
}

/**
 * Better Auth Server Instance (MySQL + Drizzle ORM)
 *
 * Manages authentication identity, credentials (`account.password`),
 * and database-backed sessions (`session`), while `profiles` remains
 * the authoritative source of application roles, account status, and
 * role-based inactivity limits (15m Admin/Instructor, 30m Student).
 */
export const auth = betterAuth({
  appName: 'Exam Prep',
  baseURL: appBaseUrl,
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins,
  disabledPaths: [
    '/update-user',
    '/change-email',
    '/delete-user',
    '/set-password',
    '/reset-password',
    '/request-password-reset',
    '/update-session',
  ],

  database: drizzleAdapter(mysqlDb, {
    provider: 'mysql',
    schema: mysqlSchema,
    // Keep sequential non-wrapped adapter operations so Better Auth databaseHooks
    // (which query/insert `profiles` via `mysqlDb`) see committed `user` and
    // `profiles` rows during signUp autoSignIn.
    transaction: false,
  }),

  rateLimit: {
    enabled: true,
    window: 60,
    max: 60,
    customRules: {
      '/sign-in/*': { window: 60, max: 10 },
      '/sign-up/*': { window: 60, max: 5 },
      '/is-username-available': { window: 60, max: 10 },
      '/forget-password': { window: 60, max: 5 },
      '/reset-password': { window: 60, max: 5 },
      '/change-password': { window: 60, max: 10 },
    },
  },

  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    autoSignIn: false,
    requireEmailVerification: false,
    revokeSessionsOnPasswordReset: true,
  },

  session: {
    // Upper bound fallback (30m); exact role-based inactivity deadlines (15m staff / 30m student)
    // and sliding activity refresh are enforced authoritatively by session-security.ts.
    expiresIn: 60 * 30,
    updateAge: 60 * 30,
    disableSessionRefresh: true,
    // Keep DB-backed validation authoritative so logout, suspension,
    // expiration, and admin role changes take effect immediately.
    cookieCache: {
      enabled: false,
    },
  },

  advanced: {
    cookiePrefix: 'exitexam',
    useSecureCookies: process.env.NODE_ENV === 'production' && isHttpsOrigin,
    ipAddress: {
      // Only trust forwarding headers when deployed behind an explicitly configured reverse proxy
      ipAddressHeaders:
        process.env.AUTH_TRUST_PROXY === 'true' ? ['x-real-ip', 'x-forwarded-for'] : [],
    },
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    },
    database: {
      generateId: () => crypto.randomUUID(),
      validateSchema: true,
    },
  },

  databaseHooks: {
    user: {
      create: {
        /**
         * Unconditionally block direct public `/sign-up/*` creation via Better Auth HTTP routes,
         * independent of env vars.
         */
        before: async (_pendingUser, context) => {
          if (context?.path?.startsWith('/sign-up')) {
            throw new APIError('FORBIDDEN', {
              message:
                "Direct Better Auth sign-up endpoints are disabled. Public account creation must use the application's controlled student registration.",
            });
          }
        },
        /**
         * Guarantee every newly created Better Auth user has an authoritative
         * domain profile row defaulting strictly to 'student' and 'active'.
         * Never accepts role overrides from public sign-up requests.
         */
        after: async (createdUser) => {
          await ensureDefaultStudentProfile(createdUser.id, createdUser.name, createdUser.email);
        },
      },
    },
    session: {
      create: {
        /**
         * Block session creation if the user lacks an authoritative profile or if
         * accountStatus !== 'active', and initialize role-specific inactivity expiration
         * (15 min Admin/Instructor, 30 min Student).
         */
        before: async (pendingSession, context) => {
          let [profile] = await mysqlDb
            .select({
              id: mysqlSchema.profiles.id,
              role: mysqlSchema.profiles.role,
              accountStatus: mysqlSchema.profiles.accountStatus,
            })
            .from(mysqlSchema.profiles)
            .where(eq(mysqlSchema.profiles.id, pendingSession.userId))
            .limit(1);

          if (!profile && context?.path?.startsWith('/sign-up')) {
            const [createdUser] = await mysqlDb
              .select({
                id: mysqlSchema.user.id,
                name: mysqlSchema.user.name,
                email: mysqlSchema.user.email,
              })
              .from(mysqlSchema.user)
              .where(eq(mysqlSchema.user.id, pendingSession.userId))
              .limit(1);

            if (createdUser) {
              await ensureDefaultStudentProfile(createdUser.id, createdUser.name, createdUser.email);

              [profile] = await mysqlDb
                .select({
                  id: mysqlSchema.profiles.id,
                  role: mysqlSchema.profiles.role,
                  accountStatus: mysqlSchema.profiles.accountStatus,
                })
                .from(mysqlSchema.profiles)
                .where(eq(mysqlSchema.profiles.id, pendingSession.userId))
                .limit(1);
            }
          }

          if (!profile) {
            throw new APIError('FORBIDDEN', {
              message: 'User profile not found. Please contact administration.',
            });
          }

          if (profile.accountStatus !== 'active') {
            throw new APIError('FORBIDDEN', {
              message: `Your account status is "${profile.accountStatus}". Access denied. Contact support.`,
            });
          }

          const nowMs = Math.floor(Date.now() / 1000) * 1000;
          const idleMs = getInactivityTimeoutMs(profile.role);

          return {
            data: {
              ...pendingSession,
              expiresAt: new Date(nowMs + idleMs),
              updatedAt: new Date(nowMs),
            },
          };
        },
      },
    },
  },

  plugins: [
    username({
      minUsernameLength: 3,
      maxUsernameLength: 30,
      usernameValidator: (val) => /^[a-zA-Z0-9_.]{3,30}$/.test(val),
    }),
    sessionSecurityPlugin(),
    nextCookies(),
  ],
});

export type AuthInstance = typeof auth;
