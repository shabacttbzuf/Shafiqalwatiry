import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Request, Response, NextFunction } from 'express';
import { execGit, ensureOfficialRepoReady, isOfficialRepoAvailable } from './gitEngine.ts';
import { ensureCopilotDevWorktree, getCopilotDevWorktreePath } from './mergeWorkbench.ts';
import { redactSecrets } from './jobStore.ts';

export const RESTAURANT_UPSTREAM_HOST = '127.0.0.1';
export const RESTAURANT_UPSTREAM_PORT = 4173;

export interface RestaurantRuntimeStatus {
  branch: 'copilot-dev';
  worktreePath: string;
  worktreeExists: boolean;
  hasNodeModules: boolean;
  starting: boolean;
  upstreamReady: boolean;
  pid: number | null;
  lastError: string | null;
}

let childProcess: ChildProcess | null = null;
let startingPromise: Promise<void> | null = null;
let upstreamReady = false;
let lastError: string | null = null;
let probeTimer: ReturnType<typeof setInterval> | null = null;
let autoBootAttempted = false;

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export function probeUpstreamPort(
  host = RESTAURANT_UPSTREAM_HOST,
  port = RESTAURANT_UPSTREAM_PORT,
  timeoutMs = 800
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function getRestaurantRuntimeStatus(): Promise<RestaurantRuntimeStatus> {
  const worktreePath = getCopilotDevWorktreePath();
  const worktreeExists = await pathExists(path.join(worktreePath, '.git'));
  const hasNodeModules = await pathExists(path.join(worktreePath, 'node_modules', '.bin', 'vite'));
  if (!upstreamReady && (childProcess !== null || hasNodeModules)) {
    upstreamReady = await probeUpstreamPort();
  }
  return {
    branch: 'copilot-dev',
    worktreePath,
    worktreeExists,
    hasNodeModules,
    starting: Boolean(startingPromise),
    upstreamReady,
    pid: childProcess?.pid ?? null,
    lastError,
  };
}

export async function ensureRestaurantRuntimeStarted(options: { forceRestart?: boolean } = {}): Promise<void> {
  if (options.forceRestart && childProcess) {
    try {
      childProcess.kill('SIGTERM');
    } catch {
      // ignore
    }
    childProcess = null;
    upstreamReady = false;
  }

  if (startingPromise) {
    return startingPromise;
  }

  startingPromise = (async () => {
    try {
      lastError = null;
      // Only check if already running on 4173 when not forcing restart
      if (!options.forceRestart && (await probeUpstreamPort())) {
        upstreamReady = true;
        return;
      }

      const worktreePath = getCopilotDevWorktreePath();
      if (!(await pathExists(path.join(worktreePath, '.git')))) {
        if (await isOfficialRepoAvailable()) {
          const repoDir = await ensureOfficialRepoReady();
          await ensureCopilotDevWorktree(repoDir);
        } else {
          lastError = 'copilot-dev worktree is not hydrated yet.';
          return;
        }
      }

      const viteBin = path.join(worktreePath, 'node_modules', '.bin', 'vite');
      if (!(await pathExists(viteBin))) {
        lastError = 'Dependencies are not installed inside worktree-copilot-dev yet.';
        return;
      }

      // Keep routeTree.gen.ts untouched unless genuinely modified by routes
      await execGit(['checkout', '--', 'src/routeTree.gen.ts'], {
        cwd: worktreePath,
        allowNonZeroExit: true,
      }).catch(() => undefined);

      const child = spawn(
        viteBin,
        ['--port', String(RESTAURANT_UPSTREAM_PORT), '--strictPort', '--host', RESTAURANT_UPSTREAM_HOST],
        {
          cwd: worktreePath,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            PORT: String(RESTAURANT_UPSTREAM_PORT),
            HOST: RESTAURANT_UPSTREAM_HOST,
            FORCE_COLOR: '0',
          },
        }
      );

      childProcess = child;

      const appendErr = (chunk: Buffer) => {
        const line = redactSecrets(chunk.toString('utf8')).trim();
        if (line) {
          lastError = line.slice(-800);
        }
      };

      child.stdout?.on('data', () => {
        // Drain stdout to prevent child pipe backpressure
      });
      child.stderr?.on('data', appendErr);
      child.once('exit', (code, signal) => {
        if (childProcess === child) {
          childProcess = null;
          upstreamReady = false;
          if (code && code !== 0) {
            lastError = `Restaurant runtime exited (code=${code}, signal=${signal ?? 'none'})`;
          }
        }
      });

      // Wait briefly (up to 15s) for initial readiness without blocking main Express startup
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (childProcess !== child) break;
        if (await probeUpstreamPort()) {
          upstreamReady = true;
          lastError = null;
          break;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
    } catch (err: any) {
      lastError = redactSecrets(String(err?.message ?? err));
    } finally {
      startingPromise = null;
    }
  })();

  return startingPromise;
}

export function scheduleRestaurantRuntimeBackgroundBoot(): void {
  if (!autoBootAttempted) {
    autoBootAttempted = true;
    void ensureRestaurantRuntimeStarted();
  }
  if (!probeTimer) {
    probeTimer = setInterval(async () => {
      const ok = await probeUpstreamPort();
      upstreamReady = ok;
      if (!ok && !startingPromise && !childProcess) {
        const worktreePath = getCopilotDevWorktreePath();
        const viteExists = await pathExists(path.join(worktreePath, 'node_modules', '.bin', 'vite'));
        if (viteExists) {
          void ensureRestaurantRuntimeStarted();
        }
      }
    }, 3000);
    probeTimer.unref();
  }
}

export function isInternalWorkbenchApiPath(reqPath: string): boolean {
  return (
    reqPath === '/api/health' ||
    reqPath === '/api/runtime/status' ||
    reqPath === '/api/runtime/restart' ||
    reqPath === '/api/ai-analyze' ||
    reqPath.startsWith('/api/jobs') ||
    reqPath.startsWith('/api/git/') ||
    reqPath.startsWith('/api/analysis/') ||
    reqPath.startsWith('/api/merge/')
  );
}

export function createRestaurantProxyMiddleware() {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (isInternalWorkbenchApiPath(req.path)) {
      return next();
    }

    if (!upstreamReady) {
      upstreamReady = await probeUpstreamPort();
    }
    if (!upstreamReady) {
      return next();
    }

    const headers: Record<string, string | string[] | undefined> = { ...req.headers };
    headers.host = `${RESTAURANT_UPSTREAM_HOST}:${RESTAURANT_UPSTREAM_PORT}`;
    if (!headers['x-forwarded-host'] && req.headers.host) {
      headers['x-forwarded-host'] = req.headers.host;
    }
    if (!headers['x-forwarded-proto']) {
      headers['x-forwarded-proto'] = req.protocol || 'http';
    }

    const proxyReq = http.request(
      {
        hostname: RESTAURANT_UPSTREAM_HOST,
        port: RESTAURANT_UPSTREAM_PORT,
        path: req.originalUrl,
        method: req.method,
        headers,
      },
      (proxyRes) => {
        res.status(proxyRes.statusCode || 200);
        for (const [key, value] of Object.entries(proxyRes.headers)) {
          if (value !== undefined) {
            res.setHeader(key, value);
          }
        }
        proxyRes.pipe(res);
      }
    );

    proxyReq.on('error', () => {
      upstreamReady = false;
      if (!res.headersSent) {
        next();
      } else {
        res.end();
      }
    });

    req.pipe(proxyReq);
  };
}

export function attachRestaurantUpgradeProxy(server: http.Server): void {
  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const reqUrl = req.url || '/';
    if (reqUrl.startsWith('/api/')) {
      socket.destroy();
      return;
    }

    const upstreamSocket = net.connect(RESTAURANT_UPSTREAM_PORT, RESTAURANT_UPSTREAM_HOST, () => {
      const headerLines = [`${req.method || 'GET'} ${reqUrl} HTTP/${req.httpVersion || '1.1'}`];
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        if (k.toLowerCase() === 'host') {
          headerLines.push(`Host: ${RESTAURANT_UPSTREAM_HOST}:${RESTAURANT_UPSTREAM_PORT}`);
        } else if (Array.isArray(v)) {
          for (const item of v) headerLines.push(`${k}: ${item}`);
        } else {
          headerLines.push(`${k}: ${v}`);
        }
      }
      headerLines.push('', '');
      upstreamSocket.write(headerLines.join('\r\n'));
      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });

    upstreamSocket.on('error', () => {
      socket.destroy();
    });
    socket.on('error', () => {
      upstreamSocket.destroy();
    });
  });
}
