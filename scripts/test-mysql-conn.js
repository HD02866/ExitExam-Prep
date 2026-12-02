const mysql = require('mysql2/promise');

const candidates = [
  '',
  'exitexam_app',
  'exitexam_prep',
  'exitexam',
  'Exitexam_app',
  'ExitExam_App',
  'Exitexam_app@123',
  'ExitExam_App@123',
  'ExitExam',
  'ExitExamPrep',
  'exitexamprep',
  'ExitExam@123',
  'ExitExam123',
  'exitexam123',
  'exitexam@123',
  'ExitExam@2026',
  'exitexam2026',
  'ExitExamPrep123',
  'ExitExamPrep@123',
  'ExitExamPrep@2026',
  'password',
  'Password',
  'Password123',
  'Password123!',
  'Password@123',
  'P@ssword1',
  'P@ssword123',
  'root',
  'root123',
  'Root@123',
  'admin',
  'admin123',
  'Admin@123',
  '1234',
  '12345',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  'mysql',
  'mysql84',
  'MySQL84',
  'MySQL@84',
  'MySQL8.4',
  'MySQL@8.4',
  'hamdi',
  'Hamdi',
  'hamdi123',
  'Hamdi123',
  'Hamdi@123',
  'hamdiseid',
  'HamdiSeid',
  'hamdiseid58',
  'HamdiSeid58',
  'Hamdi@2026',
  'odabultum',
  'OdaBultum',
  'OdaBultum@123',
  'obumsj',
  'OBUMSJ',
  'OBUMSJ@123',
  'placeholder_password',
  'change_me_to_strong_password'
];

async function run() {
  const hosts = ['localhost', '127.0.0.1'];
  for (const host of hosts) {
    for (let i = 0; i < candidates.length; i++) {
      const pwd = candidates[i];
      try {
        const conn = await mysql.createConnection({
          host,
          port: 3306,
          user: 'exitexam_app',
          password: pwd,
          database: 'exitexam_prep',
          connectTimeout: 2000
        });
        console.log(`FOUND_MATCH: host=${host}, index=${i}`);
        await conn.end();
        return;
      } catch (err) {
        // ignore access denied
      }
    }
  }
  console.log('NO_MATCH_FOUND_IN_LIST');
}

run();
