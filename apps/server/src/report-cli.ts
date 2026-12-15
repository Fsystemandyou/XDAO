/**
 * Prints the report and saves it as logs/report.txt:
 *   npm run report
 */
import { pool } from './db';
import { writeReportFile } from './report';

try {
  process.stdout.write(await writeReportFile());
} catch (err) {
  console.error(`Отчёт не получился: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
