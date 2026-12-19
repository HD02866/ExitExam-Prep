import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { username } from 'better-auth/plugins/username';
import { eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import * as mysqlSchema from '@/db/schema/mysql/index';

if (typeof window !== 'undefined') {
  throw new Error('Server auth module cannot be imported in client components.');
}

const appBaseUrl =
  process.env.BETTER_AUTH_URL ||
  process.env.NEXT_PUBLIC_APP_URL ||
  'http://localhost:3000';

const extraTrustedOrigins = (process.env.BETTER_AUTH_TRUSTED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const trustedOrigins = Array.from(
  new Set(
    [
      appBaseUrl,
      process.env.BETTER_AUTH_URL,
      process.env.NEXT_PUBLIC_APP_URL,
      ...extraTrustedOrigins,
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ].filter((v): v is string => Boolean(v))
  )
);

const isHttpsOrigin = appBaseUrl.startsWith('https://');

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

/**
 * Better Auth Server Instance (MySQL + Drizzle ORM)
 *
 * Manages authentication identity, credentials (`account.password`),
 * and database-backed sessions (`session`), while `profiles` remains
 * the authoritative source of application roles and account status.
 */
export const auth = betterAuth({
  appName: 'Exam Prep',
  baseURL: appBaseUrl,
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins,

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
    window: 10,
    max: 30,
    customRules: {
      '/sign-in/*': { window: 10, max: 20 },
      '/sign-up/*': { window: 60, max: 5 },
      '/is-username-available': { window: 60, max: 10 },
    },
  },

  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 6,
    maxPasswordLength: 128,
    autoSignIn: false,
    requireEmailVerification: false,
  },

  session: {
    // 7 days session lifetime, refreshed daily on active use
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
    // Keep DB-backed validation authoritative so logout, suspension,
    // and admin role changes take effect immediately.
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
         * independent of env vars. All public student registrations must flow through the custom
         * atomic Email OTP registration workflow.
         */
        before: async (_pendingUser, context) => {
          if (context?.path?.startsWith('/sign-up')) {
            throw new APIError('FORBIDDEN', {
              message:
                'Direct unverified sign-up is disabled. Email OTP verification is required.',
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
         * Block session creation (including direct HTTP /api/auth/sign-in/email calls)
         * if the user lacks an authoritative profile or if accountStatus !== 'active'.
         *
         * Note: During /sign-up/* autoSignIn, Better Auth queues `user.create.after`
         * until after the sign-up block completes, so `session.create.before` ensures
         * the default 'student' profile exists before validating status.
         */
        before: async (pendingSession, context) => {
          let [profile] = await mysqlDb
            .select({
              id: mysqlSchema.profiles.id,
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
    nextCookies(),
  ],
});

export type AuthInstance = typeof auth;
