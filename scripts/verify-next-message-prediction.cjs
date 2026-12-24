// Isolated end-to-end verification of the main ConeCode chat prediction UI.
// Uses a temporary profile and a deterministic loopback provider only.
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const evidence = path.resolve(process.env.PREDICTION_EVIDENCE || path.join(root, 'coverage', `next-message-prediction-${Date.now()}`));
  fs.mkdirSync(evidence, { recursive: true });
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-prediction-')));
  let normalCalls = 0;
  let predictionCalls = 0;
  let predictionCanceled = 0;
  let mode = 'success';
  const delayed = new Set();
  const sse = (res, text) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', content: text }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  };
  const provider = http.createServer((req, res) => {
    console.error('[fixture HTTP]', req.method, req.url);
    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'fixture-chat', object: 'model', created: 0, owned_by: 'fixture', context_window: 32768, supports_function_calling: false }] }));
        return;
      }
      if (req.url === '/__control') {
        if (body.mode) mode = body.mode;
        if (body.release) {
          for (const release of delayed) release();
          delayed.clear();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      if (req.url === '/__state') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ normalCalls, predictionCalls, predictionCanceled }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const prediction = body.max_tokens === 120 || body.max_completion_tokens === 120;
        if (prediction) {
          predictionCalls += 1;
          res.once('close', () => { if (!res.writableEnded) predictionCanceled += 1; });
          if (mode === 'error') {
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'sensitive fixture provider detail' } }));
            return;
          }
          const send = () => sse(res, 'Run the regression checks.');
          if (mode === 'delay') delayed.add(send);
          else send();
          return;
        }
        normalCalls += 1;
        sse(res, normalCalls === 1 ? 'Fixture reply complete.' : `Fixture reply ${normalCalls} complete.`);
        return;
      }
      res.writeHead(404).end();
    });
  });
  provider.listen(0, '127.0.0.1', () => {
    const port = provider.address().port;
    const child = require('node:child_process').spawn(require('electron'), [__filename, `--user-data-dir=${home}`], {
      cwd: home,
      stdio: 'inherit',
      env: {
        HOME: home, USERPROFILE: home, PATH: process.env.PATH, SHELL: '/bin/sh', TMPDIR: home,
        PREDICTION_EVIDENCE: evidence, PREDICTION_PROVIDER_PORT: String(port),
      },
    });
    const timeout = setTimeout(() => { child.kill('SIGKILL'); console.error('Prediction Electron verification timed out'); }, 45000);
    child.once('exit', (code) => {
      clearTimeout(timeout);
      provider.close();
      const reportPath = path.join(home, 'smoke-ok');
      if (code === 0 && fs.existsSync(reportPath)) {
        const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
        report.provider = { normalCalls, predictionCalls, predictionCanceled };
        report.evidence = evidence;
        fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2));
        console.log(JSON.stringify(report, null, 2));
        process.exitCode = 0;
      } else process.exitCode = code || 1;
    });
  });
} else {
  const { app, session } = require('electron');
  const home = process.env.HOME;
  const port = Number(process.env.PREDICTION_PROVIDER_PORT);
  assert(path.basename(home).startsWith('cc-prediction-') && fs.realpathSync(home) === fs.realpathSync(process.cwd()));
  for (const key of ['home', 'appData', 'userData', 'sessionData']) app.setPath(key, home);
  const control = async (body) => {
    const response = await fetch(`http://127.0.0.1:${port}/__control`, { method: 'POST', body: JSON.stringify(body) });
    assert(response.ok);
  };
  const state = async () => (await fetch(`http://127.0.0.1:${port}/__state`)).json();
  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
      done(details.url.startsWith(`http://127.0.0.1:${port}/`) ? {} : { cancel: true });
    });
  });
  app.once('browser-window-created', (_, win) => {
    const web = win.webContents;
    win.setSize(1280, 900);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const evalUI = (code) => web.executeJavaScript(code);
    const until = async (code, label = code) => {
      for (let i = 0; i < 120; i++) {
        if (await evalUI(code)) return;
        await wait(75);
      }
      throw Error(`Missing ${label}`);
    };
    const shot = async (name) => {
      await wait(120);
      const overflow = await evalUI(`({document:document.documentElement.scrollWidth,viewport:innerWidth,controls:[...document.querySelectorAll('button,textarea,input')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return {name:e.getAttribute('aria-label')||e.textContent?.trim()||e.tagName,left:r.left,right:r.right}}).filter(r=>r.left < -1 || r.right > innerWidth + 1)})`);
      assert(overflow.document <= overflow.viewport && overflow.controls.length === 0, `Layout overflow ${name}: ${JSON.stringify(overflow)}`);
      const image = await web.capturePage();
      assert(!image.isEmpty());
      fs.writeFileSync(path.join(process.env.PREDICTION_EVIDENCE, `${name}.png`), image.toPNG());
      return { name, viewport: overflow.viewport, document: overflow.document };
    };
    const setText = async (text) => evalUI(`(()=>{const el=document.querySelector('.chat-composer textarea');if(!el)return false;Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
    const send = async (text) => {
      assert(await setText(text));
      await evalUI(`document.querySelector('.composer-send').click()`);
    };
    const openSettings = async () => {
      await evalUI(`document.querySelector('button[title="Settings"]').click()`);
      await until(`document.querySelector('[role="dialog"][aria-label="Settings"]')!==null`, 'settings dialog');
    };
    const closeSettings = async () => {
      await evalUI(`document.querySelector('[role="dialog"][aria-label="Settings"] button[aria-label="Close"]').click()`);
      await until(`document.querySelector('[role="dialog"][aria-label="Settings"]')===null`, 'closed settings');
    };
    const togglePrediction = async () => evalUI(`(()=>{const input=[...document.querySelectorAll('[role="dialog"] input[type="checkbox"]')].find(el=>el.closest('label')?.textContent.includes('Conversation prediction'));if(!input)return false;input.click();return input.checked})()`);
    web.once('did-finish-load', async () => {
      try {
        assert(web.getURL().startsWith('file:'));
        await until(`window.electronAPI?.provider && document.querySelector('.chat-composer textarea')!==null`, 'main chat composer');
        await evalUI(`(()=>{const original=window.electronAPI.model.list.bind(window.electronAPI.model);window.electronAPI.model.list=(id)=>id==='conecode-free'?Promise.resolve([]):original(id);return true})()`);
        await evalUI(`window.electronAPI.provider.create({name:'Local prediction fixture',type:'openai',baseUrl:'http://127.0.0.1:${port}/v1',apiKey:'',enabled:true,defaultModel:'fixture-chat',timeout:3000})`);
        await until(`document.querySelector('.composer-model > button')?.textContent.includes('fixture-chat') || document.querySelector('.composer-model > button')?.textContent.includes('Select Model')`, 'model selector');
        await evalUI(`document.querySelector('.composer-model > button').click()`);
        await until(`document.querySelector('[role="dialog"][aria-label="Select Model"] button[title="Refresh"]')!==null`, 'model refresh control');
        await evalUI(`document.querySelector('[role="dialog"][aria-label="Select Model"] button[title="Refresh"]').click()`);
        await until(`document.querySelector('[role="dialog"][aria-label="Select Model"] button[title="fixture-chat"]')!==null`, 'fixture model option');
        await evalUI(`document.querySelector('[role="dialog"][aria-label="Select Model"] button[title="fixture-chat"]').click()`);
        await send('Prepare the fixture');
        await until(`document.body.textContent.includes('Fixture reply complete.') && !document.body.textContent.includes('Stop generating')`, 'completed assistant reply');
        await until(`window.electronAPI.conversation.list().then(items=>items.length===1 && items[0].id)`, 'persisted fixture conversation');
        assert.equal((await state()).predictionCalls, 0, 'default-off must not make prediction traffic');
        const initialMessages = await evalUI(`window.electronAPI.conversation.list().then(items=>window.electronAPI.message.list(items[0].id))`);
        assert.equal(initialMessages.length, 2);

        await control({ mode: 'delay' });
        await openSettings();
        assert.equal(await evalUI(`[...document.querySelectorAll('[role="dialog"] input[type="checkbox"]')].find(el=>el.closest('label')?.textContent.includes('Conversation prediction')).checked`), false);
        const layout = [await shot('01-settings-off')];
        assert.equal(await togglePrediction(), true);
        await until(`window.electronAPI.settings.get().then(s=>s.conversationPredictionEnabled===true)`, 'persisted opt-in');
        layout.push(await shot('02-settings-on'));
        await closeSettings();
        // The first eligible turn may already have completed quickly; force the next
        // turn only if the current suggestion was not requested on toggle.
        if ((await state()).predictionCalls === 0) await send('Trigger the delayed suggestion');
        await until(`document.body.textContent.includes('Suggesting your next message…') || document.body.textContent.includes('Run the regression checks.')`, 'prediction loading or ready');
        if (await evalUI(`document.body.textContent.includes('Suggesting your next message…')`)) layout.push(await shot('03-loading'));
        await control({ mode: 'success', release: true });
        await until(`document.querySelector('section[aria-label="Next message suggestion"] button')!==null`, 'ready suggestion');
        layout.push(await shot('04-suggestion-ready'));
        await evalUI(`(()=>{const section=document.querySelector('section[aria-label="Next message suggestion"]');const button=[...section.querySelectorAll('button')].find(el=>el.textContent.includes('Run the regression checks.'));button.focus();return true})()`);
        await web.sendInputEvent({ type: 'keyDown', key: 'Enter' });
        await web.sendInputEvent({ type: 'keyUp', key: 'Enter' });
        await until(`document.querySelector('.chat-composer textarea').value==='Run the regression checks.'`, 'filled but unsent draft');
        assert.equal(await evalUI(`document.activeElement===document.querySelector('.chat-composer textarea')`), true);
        const afterClick = await evalUI(`window.electronAPI.conversation.list().then(items=>window.electronAPI.message.list(items[0].id))`);
        assert.equal(afterClick.length, initialMessages.length, 'clicking a suggestion must not append a user message');
        layout.push(await shot('05-filled-not-sent'));

        // A late response after typing cannot replace the user's own draft.
        await control({ mode: 'delay' });
        await send('Second fixture turn');
        await until(`document.body.textContent.includes('Suggesting your next message…')`, 'second prediction loading');
        await setText('My own draft');
        await control({ mode: 'success', release: true });
        await wait(150);
        assert.equal(await evalUI(`document.querySelector('.chat-composer textarea').value`), 'My own draft');
        assert.equal(await evalUI(`document.querySelector('section[aria-label="Next message suggestion"]')===null`), true);

        // Provider failures are local, concise and never block normal input.
        await control({ mode: 'error' });
        await send('Third fixture turn');
        await until(`document.body.textContent.includes('No suggestion available. Your draft is unchanged.')`, 'nonblocking prediction error');
        assert.equal(await evalUI(`document.querySelector('.chat-composer textarea').disabled`), false);
        assert.equal(await evalUI(`document.body.textContent.includes('sensitive fixture provider detail')`), false);
        layout.push(await shot('06-error'));

        // Switching conversations retires an old request and never paints its response.
        await control({ mode: 'delay' });
        await send('Fourth fixture turn');
        await until(`document.body.textContent.includes('Suggesting your next message…')`, 'switch prediction loading');
        await evalUI(`document.querySelector('button[title="New Chat"]').click()`);
        await until(`document.querySelector('.chat-composer textarea')!==null`, 'new conversation');
        await control({ mode: 'success', release: true });
        await wait(150);
        assert.equal(await evalUI(`document.querySelector('section[aria-label="Next message suggestion"]')===null`), true);
        const finalState = await state();
        fs.writeFileSync(path.join(home, 'smoke-ok'), JSON.stringify({
          result: 'ok',
          defaultOffCalls: 0,
          clickAppendedMessages: 0,
          lateDraftPreserved: true,
          errorDraftUsable: true,
          switchStaleSuggestion: false,
          layout,
          finalState,
        }, null, 2));
        app.quit();
      } catch (error) {
        console.error(error.stack || error);
        try {
          console.error('Fixture providers:', await evalUI(`window.electronAPI.provider.list().then(items=>items.map(p=>({id:p.id,type:p.type,baseUrl:p.baseUrl,enabled:p.enabled})))`));
          console.error('Composer models:', await evalUI(`[...document.querySelectorAll('.composer-model')].map(el=>el.outerHTML.slice(0,1200))`));
          console.error('Open dialogs:', await evalUI(`[...document.querySelectorAll('[role="dialog"]')].map(el=>el.outerHTML.slice(0,1800))`));
        } catch (diagnosticError) {
          console.error('Diagnostic capture failed:', diagnosticError.message);
        }
        app.exit(1);
      }
    });
  });
  require(path.join(root, 'dist-electron', 'main.js'));
}
