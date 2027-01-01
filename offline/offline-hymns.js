(() => {
  const directory = new URL('./', location.href);
  const repo = new URL('../', directory);
  const metadataCache = 'catholic-hymn-offline-metadata-v1';
  const scoresCache = 'catholic-hymn-offline-scores-v1';
  const metaUrl = name => new URL('_offline-data/' + name, directory);
  const localScoreUrl = path => new URL(path.split('/').map(encodeURIComponent).join('/'), repo);
  const element = id => document.getElementById(id);
  const dialog = element('offlineDownloadDialog');
  const all = element('offlineAll');
  const month = element('offlineMonth');
  const saveMonth = element('offlineSaveMonth');
  const status = element('offlineStatus');

  async function read(name) {
    if (!('caches' in window)) return null;
    const cache = await caches.open(metadataCache);
    const response = await cache.match(metaUrl(name));
    return response ? response.json() : null;
  }
  async function put(name, data) {
    const cache = await caches.open(metadataCache);
    await cache.put(metaUrl(name), new Response(JSON.stringify(data), {
      headers:{'Content-Type':'application/json'}
    }));
  }
  function monthKey(y,m) {
    return String(y) + '-' + String(m).padStart(2,'0');
  }
  window.readOfflineHymnMonth = (y,m) => read('month-' + monthKey(y,m)).catch(() => null);
  window.readOfflinePsalmIndex = async () => {
    const records = await read('psalm-files');
    return (records || []).map(path => {
      const [,folder,file] = path.split('/');
      return {folder,file};
    });
  };

  const setup = 'serviceWorker' in navigator && 'caches' in window
    ? navigator.serviceWorker.register(new URL('offline-hymns-worker.js', directory), {scope:directory.pathname})
    : Promise.reject(new Error('이 브라우저는 오프라인 저장을 지원하지 않습니다.'));
  setup.catch(() => {});

  async function fetchJson(url) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {cache:'no-store',signal:controller.signal});
      if (!response.ok) throw new Error('다운로드 서버 연결 실패 (' + response.status + ')');
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }
  async function getManifest() {
    const data = await fetchJson(new URL('offline-hymns-assets.json', directory));
    if (!data || Array.isArray(data) || typeof data !== 'object' || !Object.keys(data).length)
      throw new Error('악보 목록을 불러오지 못했습니다.');
    return data;
  }

  async function downloadScores(paths, manifest) {
    const cache = await caches.open(scoresCache);
    const revisions = (await read('revisions')) || {};
    const work = [...new Set(paths)].filter(path => typeof manifest[path] === 'string');
    const missing = [...new Set(paths)].length - work.length;
    let cursor = 0, complete = 0, downloaded = 0, failures = missing;
    async function next() {
      while (cursor < work.length) {
        const path = work[cursor++];
        const url = localScoreUrl(path);
        try {
          if (revisions[path] !== manifest[path] || !await cache.match(url.href)) {
            const versioned = new URL(url);
            versioned.searchParams.set('offline-revision', manifest[path]);
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(),20000);
            let response;
            try { response = await fetch(versioned, {cache:'no-store',signal:controller.signal}); }
            finally { clearTimeout(timeout); }
            if (!response.ok || !response.headers.get('content-type')?.startsWith('image/'))
              throw new Error('악보 조회 실패');
            await cache.put(url.href, response);
            revisions[path] = manifest[path];
            downloaded++;
          }
        } catch (_) {
          failures++;
        }
        complete++;
        status.textContent = '악보 확인 중 ' + complete + ' / ' + work.length;
      }
    }
    await Promise.all(Array.from({length:Math.min(4,work.length)},next));
    await put('revisions',revisions);
    const psalms = [];
    for (const path of Object.keys(revisions)) {
      if (path.startsWith('responsorial-psalm/') && await cache.match(localScoreUrl(path).href)) psalms.push(path);
    }
    await put('psalm-files',psalms);
    return {downloaded,failures};
  }

  function pathsForMonth(days) {
    const result = new Set();
    for (const raw of days) {
      const day = normalizeHymnRemoteDay(raw);
      for (const list of Object.values(day.songs)) {
        for (const num of list) for (const path of hymns[num]?.pages || []) result.add(path);
      }
      for (const extra of ['입당','봉헌','성체','파견'].flatMap(key=>hymnExtrasAfter(day,key))) {
        if (isHolyHymnal(extra.label)) {
          for (const num of extra.numbers) result.add(HOLY_HYMNAL+'/hymns/'+String(num).padStart(3,'0')+'_1.webp');
        } else {
          for (const num of extra.numbers) for (const path of hymns[num]?.pages || []) result.add(path);
        }
      }
      if (isMassDay(day)) {
        for (const entry of massEntriesForDay(day))
          for (const num of entry.numbers) for (const path of hymns[num]?.pages || []) result.add(path);
      }
      const psalm = psalmUrl(day);
      if (psalm) result.add(decodeURIComponent(psalm));
    }
    return [...result];
  }

  async function locked(task) {
    all.disabled = saveMonth.disabled = true;
    status.textContent = '다운로드를 준비하고 있습니다.';
    try {
      if (!navigator.onLine) throw new Error('인터넷에 연결한 뒤 다운로드해 주세요.');
      await setup;
      await navigator.serviceWorker.ready;
      if (navigator.locks) await navigator.locks.request('catholic-hymn-offline-download',task);
      else await task();
    } catch (error) {
      status.textContent = error.name === 'AbortError' ? '서버 응답이 늦습니다. 다시 시도해 주세요.' : error.message;
    } finally {
      all.disabled = saveMonth.disabled = false;
    }
  }
  element('offlineDownloads').addEventListener('click', async () => {
    month.value = monthKey(scheduleViewYear,scheduleViewMonth);
    dialog.showModal();
    try {
      if (await read('whole-pack-complete')) all.textContent = '변경된 악보만 업데이트';
    } catch (_) {}
  });
  element('offlineClose').addEventListener('click', () => dialog.close());
  all.addEventListener('click', () => locked(async () => {
    const manifest = await getManifest();
    const result = await downloadScores(Object.keys(manifest),manifest);
    await put('whole-pack-complete',result.failures === 0);
    all.textContent = result.failures ? '전체 악보 다운로드 계속' : '변경된 악보만 업데이트';
    status.textContent = result.failures
      ? result.failures + '개 악보를 저장하지 못했습니다. 다시 누르면 이어서 확인합니다.'
      : result.downloaded ? '오프라인 준비 완료 · 악보 ' + result.downloaded + '개 저장' : '업데이트할 악보가 없습니다.';
  }));
  saveMonth.addEventListener('click', () => locked(async () => {
    if (!/^\d{4}-\d{2}$/.test(month.value)) throw new Error('저장할 달을 선택해 주세요.');
    const [y,m] = month.value.split('-').map(Number);
    const key = monthKey(y,m);
    const endpoint = new URL(HYMN_SCHEDULE_API);
    endpoint.searchParams.set('action','hymnSchedule');
    endpoint.searchParams.set('year',String(y));
    endpoint.searchParams.set('month',String(m));
    const [data,manifest,mappings] = await Promise.all([
      fetchJson(endpoint),
      getManifest(),
      fetchJson(PSALM_REMOTE_URL).catch(() => null)
    ]);
    if (!data.ok || !Array.isArray(data.days) || !data.days.length ||
        !data.days.every(day => String(day.date || '').startsWith(key+'-')))
      throw new Error('선택한 달의 성가표가 등록되어 있지 않습니다.');
    if (mappings?.ok && Array.isArray(mappings.mappings)) psalmApplyRemote(mappings.mappings);
    const result = await downloadScores(pathsForMonth(data.days),manifest);
    const psalms = Object.fromEntries(data.days.filter(day=>psalmAsset(day)).map(day=>[day.date,psalmAsset(day)]));
    await put('month-' + key, {days:data.days,psalms});
    applyHymnScheduleRemote(y,m,data.days);
    status.textContent = key + ' 성가표 저장 완료' +
      (result.failures ? ' · 악보 ' + result.failures + '개 미저장' : ' · 연결된 악보 저장 완료') +
      (mappings?.ok ? '' : ' · 최신 화답송 연결 확인 실패');
  }));
})();
