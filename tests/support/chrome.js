import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function startChrome(t) {
  const profile = await mkdtemp(join(tmpdir(), 'cuatro-e1-'));
  const chrome = spawn(process.env.CHROME_BIN ?? 'google-chrome', [
    '--headless', '--remote-debugging-pipe', '--disable-background-networking',
    '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`,
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const [requests, replies] = [chrome.stdio[3], chrome.stdio[4]];
  const pending = new Map();
  const listeners = new Map();
  const closed = once(chrome, 'close');
  let diagnostics = '';
  let input = '';
  let serial = 0;

  chrome.stderr.setEncoding('utf8');
  chrome.stderr.on('data', text => { diagnostics = (diagnostics + text).slice(-3000); });
  replies.setEncoding('utf8');
  replies.on('data', text => {
    input += text;
    let separator = input.indexOf('\0');
    while (separator >= 0) {
      const message = JSON.parse(input.slice(0, separator));
      input = input.slice(separator + 1);
      const request = pending.get(message.id);
      if (request) {
        pending.delete(message.id);
        clearTimeout(request.timer);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result);
      } else {
        listeners.get(message.sessionId)?.(message.method, message.params);
      }
      separator = input.indexOf('\0');
    }
  });

  const failPending = error => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
  };
  void closed.then(([code]) => failPending(new Error(`Chrome closed (${code}): ${diagnostics}`)), failPending);
  requests.on('error', failPending);
  t.after(async () => {
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill();
    await closed.catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });

  function command(method, params = {}, sessionId) {
    const id = ++serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chrome did not respond to ${method}: ${diagnostics}`));
      }, 5000);
      pending.set(id, { resolve, reject, timer });
      requests.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }

  await command('Browser.getVersion');
  return async (origin, beforeNavigate) => {
    const { targetId } = await command('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => command(method, params, sessionId);
    const requests = [];
    const sockets = [];
    const dialogs = [];
    listeners.set(sessionId, (method, params) => {
      if (method === 'Network.requestWillBeSent') requests.push(params.request.url);
      if (method === 'Network.webSocketCreated') sockets.push(params.url);
      if (method === 'Page.javascriptDialogOpening') {
        dialogs.push(params.message);
        void send('Page.handleJavaScriptDialog', { accept: false }).catch(failPending);
      }
    });
    await send('Page.enable');
    await send('Network.enable');
    if (beforeNavigate) await send('Page.addScriptToEvaluateOnNewDocument', { source: beforeNavigate });
    await send('Page.navigate', { url: origin });
    return {
      requests, sockets, dialogs, send,
      async evaluate(expression) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', {
          expression, returnByValue: true, awaitPromise: true,
        });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      },
    };
  };
}
