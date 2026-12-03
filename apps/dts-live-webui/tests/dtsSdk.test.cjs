const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const { createModuleLoader } = require('./helpers/load-typescript.cjs');

async function fixture({ cef = true, miss = false, timeout = false, containsPoint = false, transformResponse, darkMode = 0 } = {}) {
  const calls = { pickMasks: [], camera: [], cameraReads: [], restoredCamera: [], sequence: [], lines: [], polygons: [], paths: [], drawnPaths: [], drawParameters: [], shown: [], hidden: [], deleted: [], elevation: [], chunks: [], clicked: [], delivery: [], regions: [], errors: [], activity: [] };
  let events;
  let instance;
  calls.lighting = [];
  const window = {
    ue: { internal: {} },
    innerWidth: 800, innerHeight: 600,
    setTimeout: (callback, ms) => setTimeout(callback, ms === 1400 || ms === 800 ? 5 : timeout && ms === 30000 ? 10 : ms),
    clearTimeout,
  };
  window.DigitalTwinAPI = class {
    isCalledInCEF = cef;
    callbackIndex = 0;
    constructor(_, callbacks) { events = callbacks; instance = this; queueMicrotask(callbacks.onReady); }
    settings = { setMousePickMask: mask => { calls.pickMasks.push(mask); } };
    weather = {
      getParams: callback => {
        const response = { callbackIndex: ++this.callbackIndex, result:0, darkMode };
        setTimeout(() => cef ? window.tick_next(response) : callback(response), 0);
        if (cef) return Promise.resolve('{"accepted":true}');
      },
      setDarkMode: async enabled => {
        darkMode = Number(enabled);
        calls.lighting.push(enabled);
        return { callbackIndex: ++this.callbackIndex, result:0 };
      },
    };
    onConnectionMessage = raw => {
      const event = JSON.parse(raw);
      if (event.eventtype === 'LeftMouseButtonClick' && !(calls.pickMasks.at(-1) & 1)) return;
      events.onEvent(event);
    };
    editHelper = { setParam(...args) { calls.drawParameters.push(args); }, start() {}, cancel() {} };
    camera = {
      lookAtBBox: (...args) => { calls.sequence.push('focus'); calls.camera.push(args); },
      get: callback => {
        calls.sequence.push('capture');
        const response = { callbackIndex: ++this.callbackIndex, camera: [120, 230, 340, -45, 60, 0] };
        calls.cameraReads.push(response);
        queueMicrotask(() => cef ? window.tick_next(response) : callback(response));
      },
      set: (...args) => { calls.sequence.push('restore'); calls.restoredCamera.push(args); },
    };
    polygon = { add: data => calls.polygons.push(data), show: ids => calls.shown.push(ids), hide: ids => calls.hidden.push(ids), delete: id => calls.deleted.push(id) };
    polyline = { add: data => calls.paths.push(data), show: ids => calls.shown.push(ids), hide: ids => calls.hidden.push(ids), delete: id => calls.deleted.push(id) };
    tools = { linesIntersect: (lines, precision, details, callback) => {
      calls.lines.push(lines);
      const index = ++this.callbackIndex;
      const hits = lines.map(line => (typeof miss === 'function' ? miss(line) : miss) ? [] : [{ LineIntersectPoint: [line.start[0], line.start[1], 12] }]);
      const raw = lines.length === 1
        ? { callbackIndex:index, result:0, resultMessage:'OK', LineIntersectPoint:hits[0][0]?.LineIntersectPoint ?? null }
        : { callbackIndex:index, intersects:hits };
      const response = transformResponse ? transformResponse(raw) : raw;
      if (!timeout) queueMicrotask(() => cef ? window.tick_next(response) : callback(response));
    } };
    call = request => { queueMicrotask(() => window.tick_next({ eventtype: 'ImportXMLObject', path: request.data[0].path, resultMessage: 'Succeed' })); };
  };
  const document = {
    write() {}, writeln() {},
    createElement: name => name === 'canvas' ? { getContext: () => ({ isPointInPath: (...args) => typeof containsPoint === 'function' ? containsPoint(...args) : containsPoint }) } : {},
    head: { appendChild: script => queueMicrotask(() => script.onload()) },
  };
  const api = {
    cancelOperation: async () => ({}), submitSelection: async () => ({}),
    submitElevation: async (...args) => calls.elevation.push(args),
    submitElevationChunk: async (...args) => calls.chunks.push(args),
    submitDelivery: async (...args) => calls.delivery.push(args),
  };
  class Path2D {
    rings = [];
    moveTo(x, y) { this.rings.push([[x, y]]); }
    lineTo(x, y) { this.rings.at(-1).push([x, y]); }
    closePath() {}
  }
  const load = createModuleLoader({ window, document, Path2D, crypto: webcrypto, console }, {
    [path.resolve(__dirname, '../src/api.ts')]: api,
  });
  const { DtsSdkBridge } = load(path.join(__dirname, '../src/sdk/DtsSdkBridge.ts'));
  const { createLiveRegion } = load(path.join(__dirname, '../src/sdk/regions.ts'));
  const { samplingWindows } = load(path.join(__dirname, '../src/sdk/elevation.ts'));
  const bridge = new DtsSdkBridge({
    onReady() {}, onActivity: message => calls.activity.push(message), onError: message => calls.errors.push(message),
    onCommandComplete() {}, onRegionDrawn: region => calls.regions.push(region), onDrawingFinished() {},
    onPathDrawn: path => calls.drawnPaths.push(path),
    onRegionClicked: id => calls.clicked.push(id),
  });
  await bridge.initialize();
  return { bridge, calls, events, window, document, instance, createLiveRegion, samplingWindows, api };
}

function command() {
  return {
    sequence: 1, kind: 'sample_elevation', correlation: { connector_session_id: 's', operation_id: 'op', generation_token: 1, request_id: 'r' },
    payload: {
      lines: Array.from({ length: 2002 }, (_, i) => ({ start: [i, 0, 100], end: [i, 0, -100] })),
      batches: [
        { region_id: 'a', name: 'Area A', bbox: [0, 0, 0, 2000, 100, 10], start: 0, count: 2001 },
        { region_id: 'b', name: 'Area B', bbox: [3000, 0, 0, 3100, 100, 10], start: 2001, count: 1 },
      ],
    },
  };
}

test('transport pages share a camera window and return the original ray indices', async () => {
  const f = await fixture();
  f.api.elevationPage = async (_, page) => ({ windows: [{number:0, bbox:[0,0,0,10,10,0], groups:[
    {selection_id:'a',name:'A',indices:[1-page],lines:[{start:[1-page,0,20],end:[1-page,0,-20]}]},
  ]}]});
  const c = command();
  c.payload = {stream_results:true, page_count:2, window_count:1};
  await f.bridge.execute(c);
  assert.equal(f.calls.camera.length, 1);
  assert.deepEqual(f.calls.chunks.map(chunk => chunk[1][0]), [1,0]);
  assert.equal(f.calls.elevation.length, 1);
  f.bridge.dispose();
});

test('the screen-sized brush projects a bounded batch and hits every visible intersecting polygon', async () => {
  const f = await fixture();
  const projections = [];
  let scale = 1;
  f.instance.coord = { screen2World: (x, y) => {
    projections.push([x, y]);
    const callbackIndex = ++f.instance.callbackIndex;
    queueMicrotask(() => f.window.tick_next({ callbackIndex, result:0, worldLocation:[60+(x-60)*scale,50+(y-50)*scale,0] }));
  } };
  const rect = (x1,y1,x2,y2) => [[x1,y1,0],[x2,y1,0],[x2,y2,0],[x1,y2,0]];
  const add = (id, x1, y1, x2, y2, holes) => f.bridge.showRegion({ name:id, region_id:id,
    bbox:[x1,y1,0,x2,y2,0], coordinates:rect(x1,y1,x2,y2), holes });
  add('narrow', 72, 44, 73, 56);
  add('island', 44, 49, 45, 51);
  add('not-a-box-hit', 76, 64, 77, 65);
  add('far', 87, 49, 89, 51);
  add('inside-a-hole', 30, 20, 89, 80, [rect(39,29,81,71)]);
  add('hidden', 64, 47, 65, 48);
  f.bridge.hideRegion('hidden');
  const all = () => true;
  assert.equal(await f.bridge.sampleRegionBrushScreen(60, 50, 18, all), undefined);
  f.bridge.startRegionBrush(() => {});
  f.bridge.setRegionBrushPressed(true);
  assert.deepEqual(Array.from(await f.bridge.sampleRegionBrushScreen(60, 50, 18, all)).sort(), ['island', 'narrow']);
  assert.equal(projections.length, 9);
  assert.deepEqual(projections[0], [60, 50]);
  assert.ok(projections.slice(1).every(([x, y]) => Math.abs(Math.hypot(x-60, y-50) - 18) < 1e-8));
  assert.equal((await f.bridge.sampleRegionBrushScreen(60, 50, 4, all)).length, 0);
  assert.ok((await f.bridge.sampleRegionBrushScreen(60, 50, 36.5, all)).includes('far'));
  assert.equal(projections.length, 27);
  scale = 2;
  const filtered = await f.bridge.sampleRegionBrushScreen(60, 50, 18, id => id === 'far');
  assert.deepEqual(Array.from(filtered), ['far']);
  f.bridge.stopRegionBrush();
  f.bridge.dispose();
});

test('dense brush samples stay local and skip exact tests and repaint on unchanged faces', async t => {
  let probes = 0, projections = 0, repaints = 0;
  const f = await fixture({ containsPoint: () => { probes++; return false; } });
  const frameCallbacks = [];
  const batches = [];
  f.window.requestAnimationFrame = cb => frameCallbacks.push(cb);
  f.instance.polygon.update = items => { repaints += items.length; batches.push(items.length); };
  f.instance.coord = { screen2World(x, y) {
    projections++;
    const callbackIndex = ++f.instance.callbackIndex;
    queueMicrotask(() => f.window.tick_next({ callbackIndex, result:0, worldLocation:[x,y,0] }));
  } };
  try {
    for (let i = 0; i < 10000; i++) {
      const x = (i % 100) * 4, y = Math.floor(i / 100) * 4;
      f.bridge.showRegion({ region_id:String(i), bbox:[x,y,0,x+2,y+2,0],
        coordinates:[[x,y,0],[x+2,y,0],[x+2,y+2,0],[x,y+2,0]] });
    }
    f.bridge.startRegionBrush(() => {});
    f.bridge.setRegionBrushPressed(true);
    const enabled = new Set();
    const sample = (x, predicate) => f.bridge.sampleRegionBrushScreen(x, 200, 64, predicate);
    let candidates = 0;
    const start = performance.now();
    const first = await sample(200, () => { candidates++; return true; });
    const coldMs = performance.now() - start;
    assert.ok(first.length > 600 && candidates < 1200);
    for (const id of first) { enabled.add(id); f.bridge.setRegionSelectionAppearance(id, true); }
    assert.equal(frameCallbacks.length, 1);
    while (frameCallbacks.length) frameCallbacks.shift()();
    assert.equal(repaints, first.length);
    assert.equal(batches.length, Math.ceil(first.length / 256));
    probes = 0;
    assert.equal((await sample(200, () => false)).length, 0);
    assert.equal(probes, 0);
    const times = [];
    for (let i = 0; i < 40; i++) {
      const start = performance.now();
      const hits = await sample(201 + i, id => !enabled.has(id));
      for (const id of hits) enabled.add(id);
      times.push(performance.now() - start);
    }
    times.sort((a,b) => a-b);
    assert.ok(enabled.size > first.length);
    assert.equal(projections, 42 * 9);
    t.diagnostic(`10k rectangles; diameter 128px: ${first.length} initial hits / ${candidates} candidates in ${coldMs.toFixed(2)} ms including cold index, ${batches.length} repaint batches; warm incremental samples p95 ${times[37].toFixed(2)} ms (mock projection, excludes native repaint)`);
  } finally { f.bridge.dispose(); }
});

test('brush capture suppresses region clicks until returning to roam, without changing scene input settings', async () => {
  const f = await fixture({ containsPoint: true });
  const interact = [];
  f.instance.settings.setEnableInteract = enabled => { interact.push(enabled); };
  f.instance.coord = { screen2World: () => {} };
  f.bridge.showRegion({ region_id:'region', name:'Test', bbox:[0,0,0,10,10,0],
    coordinates:[[0,0,0],[10,0,0],[0,10,0],[0,10,0]] });
  f.bridge.startRegionBrush(() => {});
  const emit = (eventtype, MouseClickPoint) => f.events.onEvent({ eventtype, Type:'TileLayer', MouseClickPoint });
  assert.deepEqual(interact, []);
  emit('LeftMouseButtonClick', [5, 5, 0]);
  assert.deepEqual(f.calls.clicked, []);
  f.bridge.setRegionBrushCapture(false);
  emit('LeftMouseButtonClick', [5, 5, 0]);
  assert.deepEqual(f.calls.clicked, ['region']);
  f.bridge.setRegionBrushCapture(true);
  emit('LeftMouseButtonClick', [5, 5, 0]);
  assert.deepEqual(f.calls.clicked, ['region']);
  f.bridge.stopRegionBrush();
  assert.deepEqual(interact, []);
  assert.deepEqual(f.calls.pickMasks, [1]);
  f.bridge.dispose();
});

test('Actor extraction uses scoped CEF callbacks and always clears its highlight and capture', async () => {
  const f = await fixture();
  const activity = [];
  const reply = result => {
    const callbackIndex = ++f.instance.callbackIndex;
    queueMicrotask(() => {
      f.bridge.cancelSampling();
      f.window.tick_next({ callbackIndex, result });
    });
  };
  f.instance.camera.exportOrthoImage = filename => { activity.push(filename); reply(filename === 'cyan-0.png' ? 2 : 0); };
  f.instance.tileLayer = {
    getActorInfo: mockActorBounds(f),
    highlightActorsWithColor: data => { activity.push(data[0].objectIds[0]); reply(0); },
    stopHighlightActors: data => { activity.push('clear-' + data.objectIds[0]); reply(0); },
  };
  f.api.reserveActorCapture = async () => ({ capture_id: 'capture' });
  mockActorTiles(f, 1);
  f.api.actorCaptureFrameReady = async () => ({ ready: true });
  f.api.resolveActorCapture = async () => { throw new Error('Must not resolve failed capture'); };
  f.api.discardActorCapture = async id => { activity.push('discard-' + id); };
  await assert.rejects(f.bridge.extractActor({ layer: 'terrain', actor: '47', point: [2, 3, 4] }, { aborted: false }), /正交出图失败/);
  assert.deepEqual(activity, ['47', 'magenta-0.png', '47', 'cyan-0.png', 'clear-47', 'discard-capture']);
  assert.deepEqual(f.calls.lighting, [true, false]);
  f.bridge.dispose();
});

function mockActorBounds(f) {
  return async () => {
    f.instance.callbackIndex++;
    return { result:0, data:[{ boundsMin:[-10,-20,1], boundsMax:[10,20,7] }] };
  };
}

test('changing the picked Actor removes the previous blue highlight and skips stale requests', async () => {
  const f = await fixture();
  const commands = [];
  const reply = () => { f.instance.callbackIndex++; return { result:0 }; };
  f.instance.tileLayer = {
    highlightActorsWithColor: targets => { commands.push(['show', targets[0].id, targets[0].objectIds[0], ...targets[0].color]); return reply(); },
    stopHighlightActors: target => { commands.push(['hide', target.id, target.objectIds[0]]); return reply(); },
  };
  f.instance.camera.exportOrthoImage = () => {};
  f.instance.tileLayer.getActorInfo = mockActorBounds(f);
  const click = (id, actor) => ({ layer:id, actor, point:[2,3,4] });
  await f.bridge.previewActorPick(click('layer-a', 'a'));
  const skipped = f.bridge.previewActorPick(click('layer-a', 'b'));
  await f.bridge.previewActorPick(click('layer-b', 'a'));
  await skipped;
  await f.bridge.previewActorPick(null);
  assert.deepEqual(commands.map(row => row.slice(0,3)), [
    ['show','layer-a','a'], ['hide','layer-a','a'], ['show','layer-b','a'], ['hide','layer-b','a'],
  ]);
  assert.ok(commands[0][5] > commands[0][4] && commands[0][6] > 0 && commands[0][6] < 1);
  f.bridge.dispose();
});

test('whole Actor extraction never reserves a partial capture without bounds', async () => {
  const f = await fixture();
  f.instance.camera.exportOrthoImage = () => {};
  f.instance.tileLayer = {
    getActorInfo: async () => { f.instance.callbackIndex++; return { result:0, data:[] }; },
    highlightActorsWithColor() {},
    stopHighlightActors() {},
  };
  f.api.reserveActorCapture = () => assert.fail('Missing Actor bounds must not fall back to a local capture');
  await assert.rejects(f.bridge.extractActor({ layer:'terrain', actor:'47', point:[2,3,4] }, { aborted:false }), /未读到完整构件范围/);
  f.bridge.dispose();
});

test('native range drawing does not pick another Actor or create a planting region', async () => {
  const f = await fixture();
  f.instance.camera.exportOrthoImage = () => {};
  f.instance.tileLayer = {
    getActorInfo: mockActorBounds(f),
    highlightActorsWithColor() {},
    stopHighlightActors() {},
  };
  let picks = 0, range;
  f.bridge.startActorPicking(() => { picks++; });
  f.bridge.beginActorRangeDrawing(result => { range = result; });
  f.events.onEvent({ eventtype:'LeftMouseButtonClick', Type:'TileLayer', Id:'terrain',
    ObjectID:'other', MouseClickPoint:[2,2,8] });
  assert.equal(picks, 0);
  const finished = { eventtype:'EditHelperFinished', coordinates:[[0,0,8], [8,0,8], [0,8,8]] };
  f.events.onEvent(finished);
  assert.equal(f.calls.regions.length, 0);
  assert.equal(range.coordinates.length, 3);
  f.bridge.showActorRange(range);
  assert.equal(f.bridge.hasRegion(range.region_id), false);
  assert.match(f.calls.polygons[0].id, /_actor_range_/);
  await f.bridge.clearActorRangePreview();
  assert.deepEqual(f.calls.deleted, [f.calls.polygons[0].id]);
  f.bridge.beginActorRangeDrawing(() => assert.fail('a cancelled guide must not be published'));
  f.bridge.cancelActorRangeDrawing();
  f.events.onEvent(finished);
  f.bridge.dispose();
});

function mockActorTiles(f, count) {
  const next = new Map();
  f.api.nextActorCaptureTile = async (_, frame) => {
    const tile = next.get(frame) ?? 0;
    next.set(frame, tile + 1);
    return { tile: tile < count ? { tile, path: frame + '-' + tile + '.png', size: 1024,
      width: 160, location: [tile * 150, 0, 400] } : null };
  };
}

test('all tiles share one change per color and wait for completed PNGs in CEF', async () => {
  const f = await fixture();
  const activity = [];
  f.instance.camera.exportOrthoImage = async filename => {
    f.instance.callbackIndex++;
    assert.equal(f.calls.lighting.at(-1), true);
    activity.push(filename);
  };
  f.instance.tileLayer = {
    getActorInfo: mockActorBounds(f),
    highlightActorsWithColor: async data => {
      f.instance.callbackIndex++;
      activity.push(data[0].color[0] ? 'magenta' : 'cyan');
      return '{"accepted":true}';
    },
    stopHighlightActors: async () => { f.instance.callbackIndex++; activity.push('clear'); },
  };
  const range = f.createLiveRegion([[0,0,8],[8,0,8],[0,8,8]], 1);
  f.bridge.showActorRange(range);
  f.api.reserveActorCapture = async (point, bounds, clip) => {
    assert.deepEqual(JSON.parse(JSON.stringify([point, bounds, clip])), [[2,3,4], [[-10,-20,1],[10,20,7]],
      [[0,0,8],[8,0,8],[0,8,8]]]);
    assert.deepEqual(f.calls.deleted, [f.calls.polygons[0].id]);
    return { capture_id: 'capture' };
  };
  mockActorTiles(f, 2);
  let first = true;
  f.api.actorCaptureFrameReady = async (_, frame, tile) => {
    activity.push('check-' + frame + '-' + tile);
    if (first) { first = false; return { ready: false }; }
    return { ready: true };
  };
  f.api.resolveActorCapture = async () => {
    assert.deepEqual(f.calls.lighting, [true, false]);
    return { dataset_id:'actor-draft', region_count:2 };
  };
  f.api.discardActorCapture = async () => { activity.push('discard'); };
  const draft = await f.bridge.extractActor({ layer: 'terrain', actor: '47', point: [2, 3, 4] }, { aborted: false }, range.coordinates);
  assert.deepEqual(draft, { dataset_id:'actor-draft', region_count:2 });
  assert.deepEqual(activity, ['magenta', 'magenta-0.png', 'check-magenta-0', 'check-magenta-0',
    'magenta-1.png', 'check-magenta-1', 'cyan', 'cyan-0.png', 'check-cyan-0', 'cyan-1.png', 'check-cyan-1',
    'clear', 'normal-0.png', 'check-normal-0', 'normal-1.png', 'check-normal-1', 'discard']);
  f.bridge.dispose();
});

test('cancellation between tiles restores the construct and discards the files', async () => {
  const f = await fixture();
  const activity = [];
  const signal = { aborted: false };
  f.instance.camera.exportOrthoImage = async filename => {
    f.instance.callbackIndex++;
    activity.push(filename);
  };
  f.instance.tileLayer = {
    getActorInfo: mockActorBounds(f),
    highlightActorsWithColor: async () => { f.instance.callbackIndex++; activity.push('highlight'); },
    stopHighlightActors: async () => { f.instance.callbackIndex++; activity.push('clear'); },
  };
  f.api.reserveActorCapture = async () => ({ capture_id: 'capture' });
  mockActorTiles(f, 2);
  f.api.actorCaptureFrameReady = async () => {
    signal.aborted = true;
    return { ready: true };
  };
  f.api.discardActorCapture = async () => { activity.push('discard'); };
  await assert.rejects(f.bridge.extractActor({ layer: 'terrain', actor: '47', point: [2, 3, 4] }, signal), /拾取已取消/);
  assert.deepEqual(activity, ['highlight', 'magenta-0.png', 'clear', 'discard']);
  assert.deepEqual(f.calls.lighting, [true, false]);
  f.bridge.dispose();
});

function prepareLightingCapture(f) {
  const frames = [];
  let discarded = 0, resolved = 0;
  const ok = () => ({ callbackIndex: ++f.instance.callbackIndex, result:0 });
  f.instance.tileLayer = { getActorInfo:mockActorBounds(f), highlightActorsWithColor:ok, stopHighlightActors:ok };
  f.instance.camera.exportOrthoImage = file => { frames.push(file); return ok(); };
  f.api.reserveActorCapture = async () => ({ capture_id:'capture' });
  mockActorTiles(f, 1);
  f.api.actorCaptureFrameReady = async () => ({ ready:true });
  f.api.discardActorCapture = async () => { discarded++; };
  f.api.resolveActorCapture = async () => { resolved++; return { dataset_id:'a', region_count:1 }; };
  return { frames, discarded:() => discarded, resolved:() => resolved,
    run:(signal = { aborted:false }) => f.bridge.extractActor({ layer:'terrain', actor:'47', point:[2,3,4] }, signal) };
}

test('an already dark scene is sampled without writing any weather settings', async () => {
  const f = await fixture({ darkMode:1, cef:false });
  const capture = prepareLightingCapture(f);
  try {
    await capture.run();
    assert.deepEqual(capture.frames, ['magenta-0.png', 'cyan-0.png', 'normal-0.png']);
    assert.deepEqual(f.calls.lighting, []);
  } finally { f.bridge.dispose(); }
});

test('Actor ownership review uses one precise batch and rejects only uniformly identified other actors', async () => {
  const f = await fixture({darkMode:1});
  const capture = prepareLightingCapture(f);
  const calls = [];
  const groups = [[[1,2]], [[3,2],[4,2],[5,2]], [[6,2],[7,2]], [[8,2]], [[9,2]], [[10,2]]];
  const target = {Type:'TileLayer', Id:'terrain', ObjectID:47, LineIntersectPoint:[0,0,0]};
  const other = {...target, ObjectID:'road'};
  f.instance.tools.linesIntersect = (lines, precise, details) => {
    calls.push(lines.length);
    assert.ok(precise && details);
    assert.deepEqual(Array.from(lines, l=>l.start[0]), [1,3,4,5,6,7,8,9,10]);
    assert.ok(lines.every(l=>l.start[2]>7 && l.end[2]<1));
    const response = {callbackIndex:++f.instance.callbackIndex,result:0,intersects:[
      other, other,target,other, other,null, {...target,Id:'other-layer'}, {...other,LineIntersectPoint:null}, {...other,Type:'Polygon'}]};
    setTimeout(()=>f.window.tick_next(response),0);
    return Promise.resolve('{"accepted":true}');
  };
  f.api.resolveActorCapture = async (_id, verdict) => {
    if (!verdict) return {review:{start:0,points:groups}};
    assert.deepEqual(JSON.parse(JSON.stringify(verdict)), {start:0,rejected:[0,3]});
    return {dataset_id:'verified', region_count:4};
  };
  try {
    assert.equal((await capture.run()).region_count,4);
    assert.deepEqual(calls,[9]);
    assert.deepEqual(f.calls.camera,[]);
  } finally { f.bridge.dispose(); }
});

test('no result is registered after a mismatched ownership reply, scene switch or cancellation during review', async () => {
  for (const failure of ['mismatch','switch','cancel']) {
    const f = await fixture({darkMode:1});
    const capture = prepareLightingCapture(f);
    const signal = { aborted:false };
    let reviews = 0;
    f.api.resolveActorCapture = async () => { reviews++; return {review:{start:0,points:[[[1,2]],[[2,3]]]}}; };
    f.instance.tools.linesIntersect = () => {
      if (failure === 'switch') f.events.onEvent({ eventtype:'LoadProjectFinished' });
      if (failure === 'cancel') signal.aborted = true;
      return {callbackIndex:++f.instance.callbackIndex,result:0,intersects:[]};
    };
    try {
      await assert.rejects(capture.run(signal), {mismatch:/采样数量不符/, switch:/切换场景/, cancel:/取消/}[failure]);
      assert.equal(reviews,1);
      assert.equal(capture.discarded(),1);
    } finally { f.bridge.dispose(); }
  }
});

test('unknown initial lighting does not change the scene or generate geometry', async () => {
  const f = await fixture({ darkMode:null });
  const capture = prepareLightingCapture(f);
  try {
    await assert.rejects(capture.run(), /未读到 DTS 暗黑模式状态/);
    assert.deepEqual(f.calls.lighting, []);
    assert.equal(capture.frames.length, 0);
    assert.equal(capture.resolved(), 0);
    assert.equal(capture.discarded(), 1);
  } finally { f.bridge.dispose(); }
});

test('a dark-mode acknowledgement without a state change is not enough to start capture', async () => {
  const f = await fixture();
  const capture = prepareLightingCapture(f);
  f.instance.weather.setDarkMode = enabled => { f.calls.lighting.push(enabled); return { callbackIndex:++f.instance.callbackIndex, result:0 }; };
  try {
    await assert.rejects(capture.run(), /未确认暗黑模式切换/);
    assert.deepEqual(f.calls.lighting, [true,false]);
    assert.equal(capture.frames.length, 0);
    assert.equal(capture.resolved(), 0);
    assert.equal(capture.discarded(), 1);
  } finally { f.bridge.dispose(); }
});

test('capture never restores the previous project lighting into a newly loaded scene', async () => {
  const f = await fixture();
  const capture = prepareLightingCapture(f);
  f.api.actorCaptureFrameReady = async () => {
    await f.events.onEvent({ eventtype:'LoadProjectFinished' });
    return { ready:true };
  };
  try {
    await assert.rejects(capture.run(), /已切换场景/);
    assert.deepEqual(f.calls.lighting, [true]);
    assert.equal(capture.frames.length, 1);
    assert.equal(capture.resolved(), 0);
    assert.equal(capture.discarded(), 1);
  } finally { f.bridge.dispose(); }
});

test('imported polygons use one native add per page and then show by ID', async () => {
  const f = await fixture();
  const a = {region_id:'a',name:'A',coordinates:[[0,0,0],[10,0,0],[0,10,0]],bbox:[0,0,0,10,10,0]};
  const b = {...a,region_id:'b'};
  await f.bridge.addImportedPage([a,b]);
  assert.equal(f.calls.polygons.length, 1);
  assert.equal(f.calls.polygons[0].length, 2);
  f.bridge.hideRegion('a');
  f.bridge.showRegion({...a, coordinates:[]});
  assert.equal(f.calls.polygons.length, 1);
  assert.equal(f.calls.shown.length, 1);
  f.bridge.dispose();
});

test('selection repaints only fill and frame in one batch and restores the original colors', async () => {
  const f = await fixture();
  let frame;
  f.window.requestAnimationFrame = callback => { frame = callback; return 1; };
  const updates = [];
  f.instance.polygon.update = batch => updates.push(JSON.parse(JSON.stringify(batch)));
  const a = {region_id:'a',name:'A',coordinates:[[0,0,0],[10,0,0],[0,10,0]],bbox:[0,0,0,10,10,0]};
  await f.bridge.addImportedPage([a, {...a, region_id:'b'}]);
  const [first, second] = f.calls.polygons[0];
  f.bridge.setRegionSelectionAppearance('a', false);
  f.bridge.setRegionSelectionAppearance('b', true);
  f.bridge.setRegionSelectionAppearance('b', false);
  assert.deepEqual(updates, []);
  frame();
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].map(item => item.id), [first.id, second.id]);
  for (const item of updates[0]) {
    assert.deepEqual(Object.keys(item), ['id', 'color', 'frameColor']);
    assert.ok(item.color[3] < first.color[3]);
    assert.ok(item.frameColor[3] < first.frameColor[3]);
  }
  f.bridge.setRegionSelectionAppearance('a', true);
  f.bridge.setRegionSelectionAppearance('b', true);
  f.bridge.removeRegion('b');
  frame();
  assert.deepEqual(updates[1], JSON.parse(JSON.stringify([
    { id:first.id, color:first.color, frameColor:first.frameColor },
  ])));
  assert.equal(f.calls.polygons.length, 1);
  f.bridge.dispose();
});

test('drawing is local; terrain polygons belong to this bridge only', async () => {
  const f = await fixture();
  f.bridge.beginDrawing();
  f.events.onEvent({ eventtype: 'EditHelperFinished', coordinates: [[0, 0, 2], [10, 0, 3], [0, 10, 2], [0, 0, 2]] });
  assert.equal(f.calls.regions.length, 1);
  assert.equal(f.calls.elevation.length, 0);
  const region = f.calls.regions[0];
  assert.equal(JSON.stringify(region.bbox), '[0,0,2,10,10,3]');
  f.bridge.showRegion(region);
  f.bridge.showRegion(region);
  assert.equal(f.calls.polygons.length, 1);
  assert.equal(f.calls.polygons[0].style, 10);
  assert.equal(f.calls.polygons[0].frameThickness, 0.04);
  assert.match(f.calls.polygons[0].groupId, /^verdflow_selection_/);
  await f.events.onEvent({ eventtype:'LeftMouseButtonClick',Type:'Polygon',Id:f.calls.polygons[0].id });
  await f.events.onEvent({ eventtype:'LeftMouseButtonClick',Type:'Polygon',Id:'foreign' });
  assert.deepEqual(f.calls.clicked, [region.region_id]);
  f.bridge.clearRegionPreviews();
  assert.deepEqual(f.calls.deleted, [f.calls.polygons[0].id]);
  f.bridge.dispose();
});

test('open polyline drawing uses line mode, preserves path identity and reuses native visibility handles', async () => {
  const f = await fixture();
  f.bridge.beginDrawing('polyline');
  assert.equal(f.calls.drawParameters[0][1], 0);
  await f.events.onEvent({eventtype:'EditHelperFinished',coordinates:[[0,0,0],[10,0,0]]});
  assert.equal(f.calls.drawnPaths.length, 1);
  const geometry = f.calls.drawnPaths[0];
  assert.ok(geometry.path_id);
  assert.equal(geometry.region_id, undefined);
  assert.equal(f.calls.regions.length, 0);
  f.bridge.showRegion(geometry);
  const id = f.calls.paths[0].id;
  assert.equal(f.calls.polygons.length, 0);
  f.bridge.hideRegion(geometry.path_id);
  f.bridge.showRegion(geometry);
  assert.equal(f.calls.paths.length, 1);
  assert.deepEqual(f.calls.hidden, [id]);
  assert.deepEqual(f.calls.shown, [id]);
  await f.events.onEvent({eventtype:'LeftMouseButtonClick',Type:'Polyline',Id:id});
  assert.deepEqual(f.calls.clicked, [geometry.path_id]);
  f.bridge.dispose();
  assert.deepEqual(f.calls.deleted, [id]);
});

test('closed paths and cancelled late drawings do not become valid selection drafts', async () => {
  const f = await fixture();
  f.bridge.beginDrawing('polyline');
  await f.events.onEvent({eventtype:'EditHelperFinished',coordinates:[[0,0,0],[10,0,0],[0,0,0]]});
  assert.equal(f.calls.drawnPaths.length, 0);
  assert.match(f.calls.errors[0], /开放折线/);
  f.bridge.beginDrawing('polyline');
  f.bridge.cancelDrawing();
  await f.events.onEvent({eventtype:'EditHelperFinished',coordinates:[[0,0,0],[10,0,0]]});
  assert.equal(f.calls.drawnPaths.length, 0);
  f.bridge.dispose();
});

test('selection outlines scale with the short side, with bounds for tiny and very large polygons', async () => {
  const f = await fixture();
  for (const [width, height, thickness] of [[1, 1, 0.01], [10, 20, 0.04], [1000, 1000, 1], [1000, 2, 0.01]]) {
    const region = f.createLiveRegion([[0,0,0],[width,0,0],[width,height,0],[0,height,0]], 1);
    f.bridge.showRegion(region);
    assert.equal(f.calls.polygons.at(-1).frameThickness, thickness);
  }
  f.bridge.dispose();
});

test('hidden previews reuse native IDs; only removal and disposal delete owned objects', async () => {
  const f = await fixture();
  const region = f.createLiveRegion([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], 1);
  f.bridge.showRegion(region);
  const id = f.calls.polygons[0].id;
  f.bridge.hideRegion(region.region_id);
  f.bridge.hideRegion(region.region_id);
  assert.deepEqual(f.calls.hidden, [id]);
  assert.deepEqual(f.calls.deleted, []);
  await f.events.onEvent({eventtype:'LeftMouseButtonClick',Type:'Polygon',Id:id});
  assert.deepEqual(f.calls.clicked, []);
  f.bridge.showRegion(region);
  f.bridge.showRegion(region);
  assert.equal(f.calls.polygons.length, 1);
  assert.deepEqual(f.calls.shown, [id]);
  f.bridge.removeRegion(region.region_id);
  assert.deepEqual(f.calls.deleted, [id]);
  f.bridge.dispose();
  assert.deepEqual(f.calls.deleted, [id]);
});

test('holes reach the SDK and terrain picking uses an even-odd path containing inner rings', async () => {
  const f = await fixture({containsPoint: (path, x, y, rule) => {
    assert.equal(rule, 'evenodd');
    return path.rings.filter(ring => {
      const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
      return x > Math.min(...xs) && x < Math.max(...xs) && y > Math.min(...ys) && y < Math.max(...ys);
    }).length % 2 === 1;
  }});
  const region = f.createLiveRegion([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], 1);
  region.holes = [[[2,2,0],[8,2,0],[8,8,0],[2,8,0]]];
  const original = JSON.stringify(region);
  f.bridge.showRegion(region);
  assert.equal(f.calls.polygons[0].coordinates.length, 2);
  assert.equal(JSON.stringify(region), original);
  f.bridge.hideRegion(region.region_id);
  await f.events.onEvent({eventtype:'LeftMouseButtonClick',Type:'TileLayer',MouseClickPoint:[5,5,0]});
  assert.deepEqual(f.calls.clicked, []);
  await f.events.onEvent({eventtype:'LeftMouseButtonClick',Type:'TileLayer',MouseClickPoint:[1,1,0]});
  assert.deepEqual(f.calls.clicked, [region.region_id]);
  f.bridge.dispose();
});

test('a small sampling area frames actual XY points, not a 1024m cell or the full ray height', async () => {
  const f = await fixture();
  const c = command();
  c.payload.lines = [[488263,2491165],[488273,2491170]].map(([x,y]) => ({
    start: [x,y,5025], end: [x,y,-4975],
  }));
  c.payload.batches = [{region_id:'small',name:'Small',start:0,count:2,bbox:[]}];
  const windows = f.samplingWindows(c.payload.lines, c.payload.batches);
  assert.equal(windows.length, 1);
  assert.deepEqual(Array.from(windows[0].bbox), [488263,2491165,25,488273,2491170,25]);
  await f.bridge.execute(c);
  assert.equal(f.calls.camera.length, 1);
  assert.deepEqual(Array.from(f.calls.camera[0][0]), [488261,2491163,23,488275,2491172,27]);
  assert.equal(f.calls.lines[0][0].start[2], 5025);
  assert.equal(f.calls.elevation[0][1].length, 2);
  f.bridge.dispose();
});

test('single-point and grid-boundary windows keep tight framing and retain original sample indices', async () => {
  const f = await fixture();
  const lines = [1023,1025,-2].map(x => ({start:[x,10,5008],end:[x,10,-4992]}));
  const batches = [{region_id:'a',name:'A',start:0,count:3,bbox:[]}];
  const windows = f.samplingWindows(lines, batches);
  assert.equal(windows.length, 3);
  for (const w of windows) {
    assert.equal(w.bbox[3] - w.bbox[0], 0);
    assert.equal(w.bbox[4] - w.bbox[1], 0);
    assert.equal(w.bbox[2], 8);
    f.bridge.focusRegion(w);
    const box = f.calls.camera.at(-1)[0];
    assert.equal(box[3] - box[0], 4);
    assert.equal(box[4] - box[1], 4);
  }
  assert.deepEqual(Array.from(windows).flatMap(w => Array.from(w.groups[0].indices)).sort((a,b)=>a-b), [0,1,2]);
  f.bridge.dispose();
});

test('malformed Windows-path import callback is consumed without replacing the panel', async () => {
  const f = await fixture();
  let request;
  f.instance.call = value => {
    request = value;
    queueMicrotask(() => f.instance.onConnectionMessage(String.raw`{"eventtype":"ImportXMLObject","path":"D:\Local\output.xml","resultMessage":"Succeed","type":0}`));
  };
  const item = { sequence: 1, kind: 'import_xml', correlation: command().correlation,
    payload: { xml_path: 'D:\\Local\\output.xml', export_id: 'export' } };
  await f.bridge.execute(item);
  assert.equal(request.data[0].path, 'D:/Local/output.xml');
  assert.equal(f.calls.delivery.length, 1);
  assert.equal(f.calls.delivery[0][2], true);
  assert.equal(f.calls.errors.length, 0);
  f.bridge.dispose();
});

test('SDK callback and document guards are restored on dispose, without overwriting a newer owner', async () => {
  const f = await fixture();
  const guardedWrite = f.document.write;
  const guardedReceiver = f.instance.onConnectionMessage;
  assert.equal(typeof f.window.tick_next, 'function');
  f.bridge.dispose();
  assert.notEqual(f.document.write, guardedWrite);
  assert.notEqual(f.instance.onConnectionMessage, guardedReceiver);
  assert.equal(f.window.tick_next, undefined);
  f.bridge.dispose();
  await assert.rejects(f.bridge.execute(command()), /已关闭/);
  await f.events.onEvent({ eventtype: 'LeftMouseButtonClick', Type: 'TileLayer', MouseClickPoint: [0,0,0] });
  assert.equal(f.calls.clicked.length, 0);

  const newer = await fixture();
  const newerWrite = () => undefined;
  const newerTick = () => undefined;
  const newerReceiver = () => undefined;
  newer.document.write = newerWrite;
  newer.window.tick_next = newerTick;
  newer.instance.onConnectionMessage = newerReceiver;
  newer.bridge.dispose();
  assert.equal(newer.document.write, newerWrite);
  assert.equal(newer.window.tick_next, newerTick);
  assert.equal(newer.instance.onConnectionMessage, newerReceiver);
});

test('terrain clicks prefer visible regions, then hidden polygons, never removed or foreign objects', async () => {
  const f = await fixture({ containsPoint:true });
  const region = f.createLiveRegion([[100,200,0],[110,200,0],[100,210,0]],1);
  f.bridge.showRegion(region);
  const event = {eventtype:'LeftMouseButtonClick',Type:'TileLayer',Id:'terrain',MouseClickPoint:[101,201,80]};
  await f.events.onEvent(event);
  assert.deepEqual(f.calls.clicked,[region.region_id]);
  for (const changed of [{MouseClickPoint:[0,0,0]},{MouseClickPoint:[NaN,201,0]},
    {MouseClickPoint:['101',201,0]},{Type:'Polygon'},{Type:'ModelPoint'}]) {
    await f.events.onEvent({...event,...changed});
  }
  assert.equal(f.calls.clicked.length,1);
  const newer = {...region, region_id:'overlap'};
  f.bridge.showRegion(newer);
  f.bridge.hideRegion(newer.region_id);
  await f.events.onEvent(event);
  assert.equal(f.calls.clicked.at(-1),region.region_id);
  await f.events.onEvent({...event, Type:'Polygon', Id:f.calls.polygons.at(-1).id});
  assert.equal(f.calls.clicked.at(-1),region.region_id);
  f.bridge.hideRegion(region.region_id);
  await f.events.onEvent(event);
  assert.equal(f.calls.clicked.at(-1),newer.region_id);
  assert.deepEqual(f.calls.shown,[]);
  f.bridge.removeRegion(newer.region_id);
  f.bridge.removeRegion(region.region_id);
  await f.events.onEvent(event);
  assert.equal(f.calls.clicked.length,4);
  f.bridge.dispose();

  const outside = await fixture({containsPoint:false});
  outside.bridge.showRegion(region);
  await outside.events.onEvent(event);
  assert.equal(outside.calls.clicked.length,0);
  outside.bridge.dispose();
});

for (const cef of [true, false]) {
  test(`scene picking is enabled and raw SDK events locate only owned polygons (CEF=${cef})`, async () => {
    const f = await fixture({ cef });
    assert.deepEqual(f.calls.pickMasks, [1]);
    f.events.onReady();
    assert.deepEqual(f.calls.pickMasks, [1]);
    const region = f.createLiveRegion([[0,0,0],[10,0,0],[0,10,0]],1);
    f.bridge.showRegion(region);
    const event = {eventtype:'LeftMouseButtonClick',Type:'Polygon',Id:f.calls.polygons[0].id,GroupID:'',UserData:'',MouseClickPoint:[1,1,0]};
    f.instance.onConnectionMessage(JSON.stringify(event));
    assert.deepEqual(f.calls.clicked,[region.region_id]);
    f.instance.onConnectionMessage(JSON.stringify({...event,Id:'foreign'}));
    f.bridge.hideRegion(region.region_id);
    f.instance.onConnectionMessage(JSON.stringify(event));
    assert.deepEqual(f.calls.clicked,[region.region_id]);
    f.bridge.dispose();
  });

  test(`sampling visits each region, chunks points, submits once (CEF=${cef})`, async () => {
    const f = await fixture({ cef });
    await f.bridge.execute(command());
    assert.equal(f.calls.camera.length, 2);
    assert.equal(f.calls.camera[0][1], -90);
    assert.deepEqual(f.calls.lines.map(lines => lines.length), [1024, 977, 1]);
    assert.equal(f.calls.elevation.length, 1);
    const result = f.calls.elevation[0][1];
    assert.equal(result.length, 2002);
    assert.equal(result[2001].LineIntersectPoint[0], 2001);
    assert.equal(f.calls.cameraReads.length, 1);
    assert.equal(f.calls.sequence[0], 'capture');
    assert.equal(f.calls.sequence.at(-1), 'restore');
    assert.deepEqual(Array.from(f.calls.restoredCamera[0]), [120, 230, 340, -45, 60, 0.8]);
    f.bridge.dispose();
  });
}

test('cancellation during positioning prevents subsequent sampling', async () => {
  const f = await fixture();
  const execution = f.bridge.execute(command());
  f.bridge.cancelSampling();
  await assert.rejects(execution, /取消/);
  assert.equal(f.calls.lines.length, 0);
  assert.equal(f.calls.elevation.length, 0);
  f.bridge.dispose();
});

test('failed region is retried then reported without discarding another region', async () => {
  const f = await fixture({ miss: line => line.start[0] < 2001 });
  await f.bridge.execute(command());
  assert.equal(f.calls.elevation.length, 1);
  assert.equal(f.calls.elevation[0][2][0].region_id, 'a');
  assert.equal(f.calls.elevation[0][1][2001].LineIntersectPoint[2], 12);
  assert.equal(f.calls.restoredCamera.length, 1);
  f.bridge.dispose();
});

test('SDK timeouts terminate regions and report all failures', async () => {
  const f = await fixture({ timeout: true });
  await f.bridge.execute(command());
  assert.equal(f.calls.elevation.length, 1);
  assert.equal(f.calls.elevation[0][2].length, 2);
  f.bridge.dispose();
});

test('path sampling failures preserve path identity instead of inventing region IDs', async () => {
  const f = await fixture({ miss: true });
  const c = command();
  c.payload.lines = c.payload.lines.slice(0, 2);
  c.payload.batches = [{ region_id: null, path_id: 'road-a', name: 'Road A', start: 0, count: 2, bbox: [] }];
  await f.bridge.execute(c);
  assert.equal(f.calls.elevation[0][2][0].path_id, 'road-a');
  assert.equal(f.calls.elevation[0][2][0].region_id, undefined);
  assert.match(f.calls.elevation[0][2][0].reason, /未命中地形/);
  f.bridge.dispose();
});

test('late callback from cancelled sampling cannot complete a new request', async () => {
  const f = await fixture({ timeout: true });
  const first = f.bridge.execute(command());
  await new Promise(resolve => setTimeout(resolve, 7));
  f.bridge.cancelSampling();
  await assert.rejects(first);
  const next = f.bridge.execute(command());
  f.window.tick_next({ callbackIndex: 1, intersects: [] });
  await next;
  assert.equal(f.calls.elevation.length, 1);
  assert.equal(f.calls.elevation[0][2].length, 2);
  f.bridge.dispose();
});

test('streamed chunks retain original indices and enforce 2000-point chunks', async () => {
  const f = await fixture();
  const c = command();
  c.payload.lines = Array.from({ length:4501 }, (_,i) => ({start:[i%10,0,100],end:[i%10,0,-100]}));
  c.payload.batches = [{region_id:'a',name:'A',bbox:[0,0,0,10,10,0],start:0,count:4501}];
  c.payload.stream_results = true;
  await f.bridge.execute(c);
  assert.equal(f.calls.camera.length, 1);
  assert.deepEqual(f.calls.chunks.map(c=>c[1].length), [2000,2000,501]);
  assert.equal(f.calls.chunks[2][1][500],4500);
  assert.equal(f.calls.elevation[0][1],null);
  assert.equal(f.calls.elevation[0][3],true);
  f.bridge.dispose();
});

test('1024m windows reduce camera moves and retain every point across 64 regions', async () => {
  const f = await fixture();
  const c = command();
  c.payload.lines = Array.from({length:128}, (_,i) => ({
    start:[(i % 16) * 100, Math.floor(i / 16) * 100, 100],
    end:[(i % 16) * 100, Math.floor(i / 16) * 100, -100],
  }));
  c.payload.batches = Array.from({length:64}, (_,i) => ({
    region_id:`r${i}`, name:`Region ${i}`, start:i*2, count:2, bbox:[],
  }));
  c.payload.stream_results = true;
  const small = f.samplingWindows(c.payload.lines, c.payload.batches, 512);
  const large = f.samplingWindows(c.payload.lines, c.payload.batches);
  assert.equal(small.length,6);
  assert.equal(large.length,2);
  await f.bridge.execute(c);
  assert.equal(f.calls.camera.length,2);
  const indices=f.calls.chunks.flatMap(chunk=>Array.from(chunk[1])).sort((a,b)=>a-b);
  assert.deepEqual(indices,Array.from({length:128},(_,i)=>i));
  assert.equal(f.calls.elevation.length,1);
  assert.equal(f.calls.elevation[0][3],true);
  assert.equal(f.calls.elevation[0][2].length,0);
  f.bridge.dispose();
});

for (const cef of [true, false]) {
  test(`single-ray SDK object is accepted in a multi-window region (CEF=${cef})`, async () => {
    const f = await fixture({cef});
    const c = command();
    c.payload.lines = [10,20,1030].map(x=>({start:[x,0,100],end:[x,0,-100]}));
    c.payload.batches = [{region_id:'a',name:'Area A',start:0,count:3,bbox:[]}];
    c.payload.stream_results = true;
    await f.bridge.execute(c);
    assert.deepEqual(f.calls.lines.map(lines=>lines.length),[2,1]);
    assert.equal(f.calls.chunks.length,2);
    assert.equal(f.calls.chunks[1][1][0],2);
    assert.equal(f.calls.chunks[1][2][0].LineIntersectPoint[2],12);
    assert.equal(f.calls.elevation[0][2].length,0);
    f.bridge.dispose();
  });
}

test('single hit normalization still rejects missing or invalid coordinates', async () => {
  for (const position of [null, [1,2], [1,2,NaN], ['1',2,3]]) {
    const f = await fixture({transformResponse: raw=>({...raw,LineIntersectPoint:position})});
    const c = command();
    c.payload.lines = [{start:[10,0,100],end:[10,0,-100]}];
    c.payload.batches = [{region_id:'a',name:'A',start:0,count:1,bbox:[]}];
    c.payload.stream_results = true;
    await f.bridge.execute(c);
    assert.equal(f.calls.chunks.length,0);
    assert.equal(f.calls.lines.length,2);
    assert.equal(f.calls.elevation[0][2][0].region_id,'a');
    assert.match(f.calls.elevation[0][2][0].reason,/未命中地形/);
    f.bridge.dispose();
  }
});

function importCommand(path = 'D:/Local/current.xml') {
  return { sequence: 2, kind: 'import_xml', correlation: command().correlation,
    payload: { xml_path: path, export_id: path } };
}

test('XML stays pending silently; only matching full-path receipts finish the import', async () => {
  const f = await fixture({ timeout: true });
  f.instance.call = () => ({ dispatched: true });
  let done = false;
  const execution = f.bridge.execute(importCommand()).then(() => { done = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(done, false);
  assert.equal(f.calls.delivery.length, 0);
  assert.equal(f.calls.activity.some(message => /仍在等待/.test(message)), false);
  for (const response of [
    { eventtype: 'ImportXMLObject', path: 'D:/Other/current.xml', resultMessage: 'Succeed' },
    { eventtype: 'ImportXMLObject', resultMessage: 'Succeed' },
    { eventtype: 'ImportXMLObject', path: 'D:/Local/old.xml', resultMessage: 'Failed' },
  ]) f.window.tick_next(response);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  assert.equal(f.calls.errors.length, 0);
  f.window.tick_next({ eventtype: 'ImportXMLObject', path: 'd:\\local\\CURRENT.xml', resultMessage: 'Succeed' });
  await execution;
  assert.equal(f.calls.delivery[0][2], true);
  f.bridge.dispose();
});

test('cancelled import releases the wait; late callbacks and promises cannot settle the next import', async () => {
  const f = await fixture();
  let rejectOld;
  f.instance.call = () => new Promise((_, reject) => { rejectOld = reject; });
  const first = assert.rejects(f.bridge.execute(importCommand('D:/old.xml')), /原生导入可能仍在执行/);
  f.bridge.cancelPendingCommands();
  await first;
  assert.equal(f.calls.delivery.length, 0);
  f.instance.call = () => undefined;
  let completed = false;
  const next = f.bridge.execute(importCommand('D:/next.xml')).then(() => { completed = true; });
  rejectOld(new Error('late dispatch rejection'));
  f.window.tick_next({ eventtype: 'ImportXMLObject', path: 'D:/old.xml', resultMessage: 'Succeed' });
  f.document.write(String.raw`{"eventtype":"ImportXMLObject","path":"D:\old.xml","resultMessage":"Failed"}`);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(completed, false);
  f.window.tick_next({ eventtype: 'ImportXMLObject', path: 'D:/next.xml', resultMessage: 'Succeed' });
  await next;
  assert.equal(f.calls.delivery.length, 1);
  f.bridge.dispose();
});

test('a matching failure is reported, and disposing an import cancels rather than fabricating a receipt', async () => {
  const f = await fixture();
  f.instance.call = () => undefined;
  const failure = assert.rejects(f.bridge.execute(importCommand()), /missing model/);
  f.window.tick_next({ eventtype: 'ImportXMLObject', path: 'D:/Local/current.xml', resultMessage: 'missing model' });
  await failure;
  assert.equal(f.calls.delivery[0][2], false);
  const disposed = assert.rejects(f.bridge.execute(importCommand('D:/other.xml')), /停止等待/);
  f.bridge.dispose();
  await disposed;
  assert.equal(f.calls.delivery.length, 1);
});

test('Promise-based SDK imports still require the matching real receipt', async () => {
  const f = await fixture({ cef: false });
  f.instance.call = () => Promise.resolve({ dispatched: true });
  let done = false;
  const execution = f.bridge.execute(importCommand()).then(() => { done = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  await f.events.onEvent({ eventtype: 'ImportXMLObject', path: 'D:/Local/current.xml', resultMessage: 'Succeed' });
  await execution;
  assert.equal(f.calls.delivery[0][2], true);
  f.bridge.dispose();
});

test('camera is restored exactly once after cancellation during a sampling window', async () => {
  const f = await fixture();
  const execution = f.bridge.execute(command());
  const cancelled = assert.rejects(execution, /取消/);
  await new Promise(resolve => setTimeout(resolve, 1));
  f.bridge.cancelSampling();
  await cancelled;
  assert.equal(f.calls.camera.length, 1);
  assert.equal(f.calls.restoredCamera.length, 1);
  f.bridge.dispose();
  assert.equal(f.calls.restoredCamera.length, 1);
});

test('camera is restored after transport failure; Promise camera reads use the same capture path', async () => {
  const f = await fixture({ cef: false });
  f.instance.camera.get = () => Promise.resolve({ x: 1, y: 2, z: 3, pitch: -50, yaw: 70 });
  const apiError = new Error('transport failed');
  // A failure outside single-region sampling must still restore the scene view.
  f.instance.camera.lookAtBBox = () => { throw apiError; };
  await assert.rejects(f.bridge.execute(command()), /transport failed/);
  assert.deepEqual(Array.from(f.calls.restoredCamera[0]), [1, 2, 3, -50, 70, 0.8]);
  f.bridge.dispose();
});

test('a successful native import is not reported as a native failure when receipt transport fails', async () => {
  const f = await fixture();
  f.api.submitDelivery = async (...args) => { f.calls.delivery.push(args); throw new Error('receipt transport failed'); };
  await assert.rejects(f.bridge.execute(importCommand()), /receipt transport failed/);
  assert.equal(f.calls.delivery.length, 1);
  assert.equal(f.calls.delivery[0][2], true);
  f.bridge.dispose();
});

test('camera read failure is non-blocking and cannot restore an invalid pose', async () => {
  const f = await fixture();
  f.instance.camera.get = () => ({ camera: [1, 2, NaN, -45, 90] });
  await f.bridge.execute(command());
  assert.equal(f.calls.elevation.length, 1);
  assert.equal(f.calls.restoredCamera.length, 0);
  assert.ok(f.calls.errors.some(message => /无法记录视角/.test(message)));
  f.bridge.dispose();
});

for (const cef of [true, false]) {
  test(`request-scoped native completion does not require a second broadcast receipt (CEF=${cef})`, async () => {
    const replies = [
      { result: 0, resultMessage: 'OK' },
      { eventtype: 'ImportXMLObject', resultMessage: 'Succeed' },
      'Succeed',
      JSON.stringify({ result: 0, resultMessage: 'OK' }),
    ];
    for (const reply of replies) {
      const f = await fixture({ cef });
      f.instance.call = () => Promise.resolve(reply);
      await f.bridge.execute(importCommand());
      assert.equal(f.calls.delivery[0][2], true);
      f.bridge.dispose();
    }
  });
}

test('late request-scoped completion cannot finish a new import and direct failures stay failures', async () => {
  const f = await fixture();
  let completeOld;
  f.instance.call = () => new Promise(resolve => { completeOld = resolve; });
  const old = assert.rejects(f.bridge.execute(importCommand('D:/old.xml')), /停止等待/);
  f.bridge.cancelPendingCommands();
  await old;
  f.instance.call = () => undefined;
  let done = false;
  const current = f.bridge.execute(importCommand()).then(() => { done = true; });
  completeOld({ result: 0, resultMessage: 'OK' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  f.window.tick_next({ eventtype: 'ImportXMLObject', path: 'D:/Local/current.xml', resultMessage: 'Succeed' });
  await current;
  f.instance.call = () => Promise.resolve({ result: 1, resultMessage: 'native failure' });
  await assert.rejects(f.bridge.execute(importCommand()), /native failure/);
  assert.equal(f.calls.delivery.at(-1)[2], false);
  f.bridge.dispose();
});
