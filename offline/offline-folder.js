(() => {
  const script = document.currentScript;
  const repo = new URL('../', script.src);
  const supported = typeof window.showDirectoryPicker === 'function' && window.isSecureContext;
  const host = document.querySelector('header');
  if (!host) return;

  const style = document.createElement('style');
  style.textContent = `
    .offline-folder-launch,.offline-folder-dialog button,.offline-folder-dialog a{font:inherit;border-radius:10px;padding:8px 12px;min-height:44px;cursor:pointer}
    .offline-folder-launch{float:right;color:inherit;border:1px solid currentColor;background:transparent;margin-inline-start:8px}
    .offline-folder-dialog{border:1px solid #b8d4c9;border-radius:14px;width:min(430px,calc(100% - 24px));padding:16px;color:#193229}
    .offline-folder-dialog::backdrop{background:#072b2477}
    .offline-folder-dialog h2{margin-top:0}
    .offline-folder-actions{display:flex;gap:8px;flex-wrap:wrap}
    .offline-folder-actions[hidden]{display:none}
  `;
  document.head.append(style);
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'offline-folder-launch';
  trigger.textContent = '오프라인 성가책';
  trigger.setAttribute('aria-haspopup', 'dialog');
  host.prepend(trigger);

  const dialog = document.createElement('dialog');
  dialog.className = 'offline-folder-dialog';
  dialog.setAttribute('aria-label', '오프라인 성가책');
  dialog.innerHTML = `
    <h2>오프라인 성가책</h2>
    <p data-intro></p>
    <div class="offline-folder-actions" data-folder-actions>
      <button type="button" data-install>폴더에 전체 저장</button>
      <button type="button" data-update>변경분 업데이트</button>
    </div>
    <p role="status" aria-live="polite" data-status></p>
    <div class="offline-folder-actions">
      <a data-book>앱에서 오프라인 성가책 열기</a>
      <form method="dialog"><button>닫기</button></form>
    </div>`;
  document.body.append(dialog);
  dialog.querySelector('[data-book]').href = new URL('offline/offline-hymns.html', repo);
  dialog.querySelector('[data-folder-actions]').hidden = !supported;
  dialog.querySelector('[data-intro]').textContent = supported
    ? '처음에는 저장할 위치를 선택하세요. 다음에는 Offline-Hymns 폴더를 선택해 변경된 파일만 받으세요.'
    : '이 브라우저에서는 오프라인 성가책을 열어 앱 안에 악보를 저장할 수 있습니다.';
  const status = dialog.querySelector('[data-status]');
  const install = dialog.querySelector('[data-install]');
  const update = dialog.querySelector('[data-update]');
  trigger.onclick = () => dialog.showModal();

  function safePath(path) {
    return typeof path === 'string' && path.split('/').every(part =>
      part && part !== '.' && part !== '..' && !/[\\:\u0000-\u001f]/.test(part)
    );
  }

  function bookUrl(path) {
    return new URL(path.split('/').map(encodeURIComponent).join('/'), repo);
  }

  async function digest(bytes) {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  }

  async function targetFile(root, path, create) {
    const segments = path.split('/');
    const filename = segments.pop();
    let directory = root;
    for (const segment of segments) {
      directory = await directory.getDirectoryHandle(segment, {create});
    }
    return directory.getFileHandle(filename, {create});
  }

  async function sameFile(root, path, item) {
    try {
      const file = await (await targetFile(root, path, false)).getFile();
      return file.size === item.size && await digest(await file.arrayBuffer()) === item.sha256;
    } catch (error) {
      if (error.name === 'NotFoundError') return false;
      throw error;
    }
  }

  async function download(url, read) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(url, {cache: 'no-store', signal: controller.signal});
      if (!response.ok) throw new Error(`서버 응답 오류 (HTTP ${response.status})`);
      return await read(response);
    } catch (error) {
      if (controller.signal.aborted) throw new Error('서버 응답이 25초 안에 오지 않았습니다.');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function writeFile(root, path, item, showStep) {
    const url = bookUrl(item.source);
    url.searchParams.set('v', item.sha256);
    showStep('내려받는 중');
    const bytes = await download(url, response => response.arrayBuffer());
    if (bytes.byteLength !== item.size || await digest(bytes) !== item.sha256) {
      throw new Error('서버 파일 버전이 목록과 다릅니다.');
    }
    showStep('기기에 저장 중');
    const writable = await (await targetFile(root, path, true)).createWritable();
    try {
      await writable.write(bytes);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
  }

  async function sync(root) {
    status.textContent = '서버에서 파일 목록을 불러오는 중입니다.';
    const manifest = await download(new URL('offline/offline-folder-manifest.json', repo), response => response.json());
    const html = 'Offline-Hymns.html';
    if (manifest.schema !== 1 || !Object.hasOwn(manifest.files ?? {}, html)) {
      throw new Error('오프라인 성가책 파일 목록 형식이 올바르지 않습니다.');
    }
    const entries = Object.entries(manifest.files);
    for (const [path, item] of entries) {
      if (!safePath(path) || !safePath(item?.source) || !/^[0-9a-f]{64}$/.test(item.sha256)
        || !Number.isSafeInteger(item.size) || item.size < 0) {
        throw new Error('오프라인 성가책 파일 목록에 잘못된 항목이 있습니다.');
      }
    }
    const assets = entries.filter(([path]) => path !== html);
    // Try the smallest actual asset first so permission errors surface before a long transfer.
    const first = assets.reduce((smallest, entry) =>
      smallest === null || entry[1].size < smallest[1].size ? entry : smallest, null);
    const ordered = first ? [first, ...assets.filter(entry => entry !== first)] : assets;
    let checked = 0;
    let changed = 0;
    // Install the viewer last. On retry, previously verified files are skipped.
    for (const [path, item] of [...ordered, [html, manifest.files[html]]]) {
      const showStep = step => {
        status.textContent = `${checked + 1}/${entries.length} · ${step} · 저장 ${changed}개 · ${path}`;
      };
      showStep('기존 파일 확인 중');
      try {
        if (!await sameFile(root, path, item)) {
          await writeFile(root, path, item, showStep);
          changed++;
        }
      } catch (error) {
        throw new Error(`${path}: ${error.message} 다시 실행하면 남은 파일부터 확인합니다.`);
      }
      checked++;
    }
    status.textContent = changed
      ? `저장 완료 · ${changed}개 파일 갱신. Offline-Hymns.html을 다시 열어 주세요.`
      : '이미 최신 상태입니다.';
  }

  async function choose(isUpdate) {
    install.disabled = update.disabled = true;
    status.textContent = '저장 폴더를 선택하세요.';
    try {
      const picked = await window.showDirectoryPicker({id: 'offline-hymns', mode: 'readwrite'});
      if (isUpdate && picked.name !== 'Offline-Hymns') {
        throw new Error('기존 Offline-Hymns 폴더를 직접 선택해 주세요.');
      }
      status.textContent = '선택한 폴더를 여는 중입니다.';
      const root = picked.name === 'Offline-Hymns'
        ? picked : await picked.getDirectoryHandle('Offline-Hymns', {create: true});
      if (navigator.locks) {
        await navigator.locks.request('catholic-hymn-offline-folder', {ifAvailable: true}, async lock => {
          if (!lock) throw new Error('다른 창에서 저장하는 중입니다.');
          await sync(root);
        });
      } else {
        await sync(root);
      }
    } catch (error) {
      status.textContent = error.name === 'AbortError' ? '폴더 선택을 취소했습니다.' : (error.message || error.name);
    } finally {
      install.disabled = update.disabled = false;
    }
  }
  install.onclick = () => choose(false);
  update.onclick = () => choose(true);
})();
