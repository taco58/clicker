import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runAttendance } from '../src/attend.js';
import type { Config } from '../src/config.js';

interface RecordedEvent {
  type: string;
  detail: unknown;
  ts: number;
}

describe('iClicker attendance runner', () => {
  let server: http.Server;
  let baseUrl: string;
  let events: RecordedEvent[] = [];
  let webhookPayloads: Array<{ content: string }> = [];
  let tempRoot: string;

  before(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'iclicker-test-'));
    const mockHtml = fs.readFileSync(path.resolve('tests/mock-poll.html'), 'utf-8');

    server = http.createServer((req, res) => {
      const url = req.url ?? '/';

      if (req.method === 'POST' && url === '/event') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          events.push(JSON.parse(body) as RecordedEvent);
          res.writeHead(204);
          res.end();
        });
        return;
      }

      if (req.method === 'POST' && url === '/webhook') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          webhookPayloads.push(JSON.parse(body) as { content: string });
          res.writeHead(204);
          res.end();
        });
        return;
      }

      if (req.method === 'POST' && url.startsWith('/login')) {
        res.writeHead(302, {
          'Set-Cookie': 'auth=ok; Path=/',
          Location: '/protected',
        });
        res.end();
        return;
      }

      if (url.startsWith('/protected')) {
        const cookie = req.headers.cookie ?? '';
        if (!cookie.includes('auth=ok')) {
          res.writeHead(302, { Location: '/login' });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(mockHtml);
        return;
      }

      if (url.startsWith('/login')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <!doctype html>
          <html>
            <body>
              <form id="login-form" action="/login" method="post">
                <input type="text" name="username" />
                <input type="password" name="password" />
                <button type="submit">Sign In</button>
              </form>
            </body>
          </html>
        `);
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(mockHtml);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        assert(addr && typeof addr === 'object');
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('joins session, answers Poll 1 once within jitter, resets, and answers Poll 2', async () => {
    events = [];
    webhookPayloads = [];

    const config: Config = {
      courseName: 'CMPT 120',
      courseUrl: `${baseUrl}/course`,
      targetChoice: 'B',
      durationMinutes: 0.2, // ~12 seconds
      minDelayMs: 150,
      maxDelayMs: 350,
      pollIntervalMs: 100,
      discordWebhookUrl: `${baseUrl}/webhook`,
      userDataDir: path.join(tempRoot, 'profile-poll'),
      logsDir: path.join(tempRoot, 'logs-poll'),
    };

    const exitCode = await runAttendance(config);
    assert.equal(exitCode, 0);

    const joinEvents = events.filter((e) => e.type === 'join');
    assert.equal(joinEvents.length, 1, 'should click Join Session exactly once');

    const poll1Start = events.find((e) => e.type === 'poll_start' && e.detail === 1);
    const poll2Start = events.find((e) => e.type === 'poll_start' && e.detail === 2);
    assert(poll1Start, 'Poll 1 should have started');
    assert(poll2Start, 'Poll 2 should have started');

    const answers = events.filter((e) => e.type === 'answer') as Array<{
      type: string;
      detail: { poll: number; choice: string };
      ts: number;
    }>;

    const poll1Answers = answers.filter((a) => a.detail.poll === 1);
    const poll2Answers = answers.filter((a) => a.detail.poll === 2);

    assert.equal(poll1Answers.length, 1, 'should answer Poll 1 exactly once');
    assert.equal(poll1Answers[0].detail.choice, 'B');
    const poll1Delay = poll1Answers[0].ts - poll1Start.ts;
    assert(
      poll1Delay >= config.minDelayMs - 20,
      `Poll 1 click delay (${poll1Delay}ms) should respect minDelayMs (${config.minDelayMs}ms)`,
    );

    assert.equal(poll2Answers.length, 1, 'should answer Poll 2 exactly once after state reset');
    assert.equal(poll2Answers[0].detail.choice, 'B');

    assert.equal(webhookPayloads.length, 4);
    assert.match(webhookPayloads[0].content, /^Started CMPT 120/);
    assert.match(webhookPayloads[1].content, /^Answered poll #1 on CMPT 120: selected "B"/);
    assert.match(webhookPayloads[2].content, /^Answered poll #2 on CMPT 120: selected "B"/);
    assert.match(webhookPayloads[3].content, /Finished CMPT 120: answered 2 polls/);
  });

  it('captures screenshot, fires Discord alert, and exits with code 1 when auth expires', async () => {
    events = [];
    webhookPayloads = [];

    const logsDir = path.join(tempRoot, 'logs-auth');
    const config: Config = {
      courseName: 'CMPT 120',
      courseUrl: `${baseUrl}/login`,
      targetChoice: 'A',
      durationMinutes: 1,
      minDelayMs: 100,
      maxDelayMs: 200,
      pollIntervalMs: 100,
      discordWebhookUrl: `${baseUrl}/webhook`,
      userDataDir: path.join(tempRoot, 'profile-auth'),
      logsDir,
    };

    const exitCode = await runAttendance(config);
    assert.equal(exitCode, 1);

    const screenshots = fs.readdirSync(logsDir).filter((f) => f.startsWith('auth-expired-') && f.endsWith('.png'));
    assert.equal(screenshots.length, 1, 'should save an auth-expired screenshot');

    assert.equal(webhookPayloads.length, 1);
    assert.equal(
      webhookPayloads[0].content,
      'iClicker session expired — re-run login and sync-auth.sh',
    );
  });

  it('auto-relogs in via direct credentials when auth expires and credentials are configured', async () => {
    events = [];
    webhookPayloads = [];

    const config: Config = {
      courseName: 'CMPT 120',
      courseUrl: `${baseUrl}/protected`,
      targetChoice: 'C',
      durationMinutes: 0.2,
      minDelayMs: 150,
      maxDelayMs: 300,
      pollIntervalMs: 100,
      discordWebhookUrl: `${baseUrl}/webhook`,
      iclickerEmail: 'student@example.com',
      iclickerPassword: 'secret-password',
      userDataDir: path.join(tempRoot, 'profile-relogin'),
      logsDir: path.join(tempRoot, 'logs-relogin'),
    };

    const exitCode = await runAttendance(config);
    assert.equal(exitCode, 0);
    assert.equal(events.filter((e) => e.type === 'answer').length, 2);
    assert.equal(fs.existsSync(path.join(config.userDataDir, 'storage-state.json')), true);
  });
});
