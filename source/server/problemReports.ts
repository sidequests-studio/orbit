import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import packageJson from '../package.json' with { type: 'json' };
import type { ProblemReportSummary } from '../shared/types.js';
import type { NexusDatabase } from './db.js';

/**
 * 0.57.6 (Day 2 #1): "Report a problem". Anyone signed in sends what happened, an optional picture of the Orbit
 * window and the app's recent log; the server's owner (NEXUS_OWNER in the settings file) lists them and downloads
 * them.
 * 0.59 bugs (#13–#15): a report downloads as a .txt (no more .zip), numbered by when it was sent (oldest is #1);
 * "Download all" puts every report in one .txt in that order. The picture downloads on its own, named after the
 * report's id (a random UUID, never the same twice). The app's log stays on the server (not in the .txt).
 * 0.67.2 (design choice): anyone in a group chat reads and downloads the reports too; only the owner
 * deletes them.
 * 0.67.4 (design choice): publishers delete them too, one at a time or all at once.
 */
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
// 0.81.1 (security): reports are capped in number and size, and past the cap new ones are refused (the owner and
// publishers clear them) rather than pushing out anyone's older ones; a sender keeps only their own newest few.
const KEEP_REPORTS = 100;
const KEEP_PER_SENDER = 5;
const MAX_STORED_BYTES = 200 * 1024 * 1024;
const reportSchema = z
  .object({
    text: z.string().trim().min(1).max(5000),
    details: z
      .record(z.string().min(1).max(40), z.string().max(500))
      .refine((value) => Object.keys(value).length <= 30, 'Too many details'),
    log: z.string().max(200_000),
    screenshot: z
      .string()
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/)
      .nullable(),
  })
  .strict();
type Row = {
  id: string;
  username: string;
  display_name: string;
  text: string;
  details: string;
  log: string;
  screenshot: Uint8Array | null;
  created_at: number;
};

export function registerProblemReports(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    /** The sender's names, kept with the report (it stays if the account goes). */
    names: (userId: string) => { username: string; displayName: string };
    /** Whether this account may delete reports (whoever runs the server, and publishers). */
    deleter: (userId: string) => boolean;
    /** Whether this account may read the reports (the owner, and anyone in a group chat). */
    reader: (userId: string) => boolean;
    rateKey: (request: FastifyRequest) => string;
  },
) {
  const insert = database.sqlite.prepare(
    `INSERT INTO problem_reports (id, user_id, username, display_name, text, details, log, screenshot, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const trimOwn = database.sqlite.prepare(
    `DELETE FROM problem_reports WHERE user_id=? AND id NOT IN
       (SELECT id FROM problem_reports WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
  );
  const totals = database.sqlite.prepare(
    'SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(length(screenshot), 0) + length(log)), 0) AS bytes FROM problem_reports',
  );
  const list = database.sqlite.prepare(
    `SELECT id, username, display_name, substr(text, 1, 200) AS text, screenshot IS NOT NULL AS picture, created_at
     FROM problem_reports ORDER BY created_at DESC`,
  );
  const read = database.sqlite.prepare('SELECT * FROM problem_reports WHERE id=?');
  // Only what the text needs: never every picture (up to 8 MB each) at once.
  const all = database.sqlite.prepare(
    `SELECT id, username, display_name, text, details, screenshot IS NOT NULL AS screenshot, created_at
     FROM problem_reports ORDER BY created_at, id`,
  );
  // Its number: how many were sent before it (the same order as "Download all"), and how many there are.
  const place = database.sqlite.prepare(
    `SELECT (SELECT COUNT(*) FROM problem_reports WHERE created_at < ? OR (created_at = ? AND id < ?)) + 1 AS number,
       (SELECT COUNT(*) FROM problem_reports) AS total`,
  );
  const drop = database.sqlite.prepare('DELETE FROM problem_reports WHERE id=?');
  const dropAll = database.sqlite.prepare('DELETE FROM problem_reports');
  const deleterOnly = (request: FastifyRequest) => {
    if (!options.deleter(options.user(request)))
      throw Object.assign(new Error('Only the server owner and publishers delete problem reports'), {
        statusCode: 403,
      });
  };
  const readerOnly = (request: FastifyRequest) => {
    if (!options.reader(options.user(request)))
      throw Object.assign(new Error('Only people in a group chat on this server see problem reports'), {
        statusCode: 403,
      });
  };
  const found = (id: string) => {
    const row = read.get(id) as Row | undefined;
    if (!row) throw Object.assign(new Error('Report not found'), { statusCode: 404 });
    return row;
  };
  const idParams = z.object({ id: z.string().uuid() });

  app.post(
    '/api/problem-reports',
    {
      bodyLimit: Math.ceil((MAX_PICTURE_BYTES * 4) / 3) + 512 * 1024,
      config: { rateLimit: { max: 5, timeWindow: '10 minutes', keyGenerator: options.rateKey } },
    },
    async (request) => {
      const userId = options.user(request);
      const body = reportSchema.parse(request.body);
      const picture = body.screenshot ? Buffer.from(body.screenshot.split(',')[1], 'base64') : null;
      if (picture && (picture.length > MAX_PICTURE_BYTES || !picture.subarray(0, 8).equals(PNG_SIGNATURE)))
        throw Object.assign(new Error('The picture must be a PNG of 8 MB or less'), { statusCode: 400 });
      const id = randomUUID();
      const names = options.names(userId);
      database.orm.transaction(() => {
        insert.run(
          id,
          userId,
          names.username,
          names.displayName,
          body.text,
          JSON.stringify(body.details),
          body.log,
          picture,
          Date.now(),
        );
        trimOwn.run(userId, userId, KEEP_PER_SENDER);
        const { n, bytes } = totals.get() as { n: number; bytes: number };
        // Thrown inside the transaction, so the new report (and the trim) are undone. A 4xx, so the app shows why.
        if (n > KEEP_REPORTS || bytes > MAX_STORED_BYTES)
          throw Object.assign(
            new Error('Problem reports are full. Ask whoever runs the server to clear them, then try again.'),
            { statusCode: 409 },
          );
      });
      return { id };
    },
  );

  app.get('/api/problem-reports', async (request): Promise<{ reports: ProblemReportSummary[] }> => {
    readerOnly(request);
    const rows = list.all() as (Pick<Row, 'id' | 'username' | 'display_name' | 'text' | 'created_at'> & {
      picture: number;
    })[];
    return {
      reports: rows.map((row) => ({
        id: row.id,
        from: { username: row.username, displayName: row.display_name },
        text: row.text,
        picture: !!row.picture,
        createdAt: row.created_at,
      })),
    };
  });

  app.get('/api/problem-reports/download', async (request, reply) => {
    readerOnly(request);
    const rows = all.all() as (Omit<Row, 'screenshot' | 'log'> & { screenshot: number })[];
    reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="orbit-reports.txt"');
    return rows.length
      ? rows.map((row, index) => reportText(row, index + 1, rows.length)).join('\r\n\r\n')
      : 'No problem reports.\r\n';
  });

  app.get('/api/problem-reports/:id/download', async (request, reply) => {
    readerOnly(request);
    const row = found(idParams.parse(request.params).id);
    const { number, total } = place.get(row.created_at, row.created_at, row.id) as {
      number: number;
      total: number;
    };
    reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="orbit-report-${number}-${row.username}.txt"`);
    return reportText(row, number, total);
  });

  app.get('/api/problem-reports/:id/picture', async (request, reply) => {
    readerOnly(request);
    const row = found(idParams.parse(request.params).id);
    if (!row.screenshot) throw Object.assign(new Error('This report has no picture'), { statusCode: 404 });
    reply
      .header('Content-Type', 'image/png')
      .header('Content-Disposition', `attachment; filename="${row.id}.png"`);
    return Buffer.from(row.screenshot);
  });

  app.delete('/api/problem-reports/:id', async (request) => {
    deleterOnly(request);
    drop.run(idParams.parse(request.params).id);
    return { ok: true };
  });

  app.delete('/api/problem-reports', async (request) => {
    deleterOnly(request);
    return { deleted: dropAll.run().changes };
  });
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** One report, readable in Notepad, under its "REPORT #n of N" heading (the same for one or all of them). */
export function reportText(
  row: Pick<Row, 'id' | 'username' | 'display_name' | 'text' | 'details' | 'created_at'> & {
    /** The picture, or just whether there is one. */
    screenshot: unknown;
  },
  number: number,
  total: number,
) {
  const details = Object.entries(JSON.parse(row.details) as Record<string, string>);
  const sent = `${new Date(row.created_at).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  const rule = '='.repeat(60);
  return [
    rule,
    `REPORT #${number} of ${total} | ${sent} | ${row.username}`,
    rule,
    '# Orbit problem report',
    '',
    `- From: ${row.display_name} (@${row.username})`,
    `- Sent: ${sent}`,
    `- Server version: ${packageJson.version}`,
    `- Picture: ${row.screenshot ? `${row.id}.png` : 'none'}`,
    `- Report id: ${row.id}`,
    '',
    '## What happened',
    '',
    row.text,
    '',
    '## Details',
    '',
    ...details.map(([name, value]) => `- ${name}: ${value}`),
    '',
  ].join('\r\n');
}
