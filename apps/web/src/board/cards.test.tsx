import type { Element } from '@inkadra/doc-schema';
import type { BoardCount } from '@inkadra/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Card, naturalHeight } from './cards.tsx';
import { BoardCountsContext, GuestModeContext, ScaleContext } from './context.ts';

const state = vi.hoisted(() => ({
  preview: null as string | null,
  progress: null as number | null,
  editing: null as string | null,
  readOnly: false,
  kind: 'file',
  status: 'ready' as 'ready' | 'missing' | 'loading',
  asset: {} as Record<string, unknown>,
  boards: [
    { id: 'b1', title: 'Location Scout', kind: 'board', myRole: 'editor' },
    { id: 'b2', title: 'Storyboard 1', kind: 'storyboard', myRole: 'editor' },
  ],
  projectId: 'p1',
  boardCounts: null as ReadonlyMap<string, BoardCount> | null,
}));
vi.mock('./context.ts', async (original) => ({
  ...(await original<object>()),
  useBoard: () => ({ ...state, store: { takeAdded: () => false }, setEditing: vi.fn() }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number; percent?: number }) =>
      opts?.count !== undefined
        ? `${key}:${opts.count}`
        : opts?.percent !== undefined
          ? `${key}:${opts.percent}`
          : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('./assets.ts', async (original) => ({
  ...(await original<object>()),
  useAsset: () =>
    state.status === 'loading'
      ? undefined
      : state.status === 'missing'
        ? 'missing'
        : {
            id: 'asset-id',
            kind: state.kind,
            mime: 'application/pdf',
            filename: 'schedule.pdf',
            size: 1024,
            status: 'ready',
            url: '/api/v1/assets/asset-id/file',
            width: null,
            height: null,
            durationMs: null,
            videoCodec: null,
            audioCodec: null,
            frameRate: null,
            pageCount: null,
            proxy: null,
            waveformUrl: null,
            exif: null,
            variants: [],
            ...state.asset,
          },
  pickVariant: (asset: { variants: Array<{ url: string }> }) => asset.variants.at(-1)?.url ?? '',
}));
vi.mock('./uploads.ts', () => ({
  useUploadProgress: () => state.progress,
  useUploads: () => [],
  localPreview: () => state.preview,
}));
vi.mock('./CardReview.tsx', () => ({ CardReview: () => null }));

const file = {
  id: 'file_caption_01',
  type: 'file',
  assetId: 'asset-id',
  x: 0,
  y: 0,
  w: 240,
  z: 'a0',
  parent: null,
  createdBy: null,
  createdAt: 0,
} as const;
const render = (element: Element) =>
  renderToStaticMarkup(
    <BoardCountsContext.Provider value={state.boardCounts}>
      <Card element={element} selected={false} editing={state.editing ?? undefined} />
    </BoardCountsContext.Provider>,
  );

describe('file card captions', () => {
  it('shows a plain-text caption below regular, video, loading and missing file cards', () => {
    for (const kind of ['file', 'video']) {
      for (const status of ['ready', 'loading', 'missing'] as const) {
        Object.assign(state, { kind, status, editing: null, readOnly: false });
        vi.stubGlobal('window', { devicePixelRatio: 1 });
        const html = render({ ...file, caption: 'Observatory <schedule>' });
        expect(html).toContain('<div class="card__caption">Observatory &lt;schedule&gt;</div>');
      }
    }
    vi.unstubAllGlobals();
  });

  it('leaves old file cards without a caption unchanged', () => {
    Object.assign(state, { kind: 'file', status: 'ready', editing: null, readOnly: false });
    expect(render(file)).toContain('schedule.pdf');
    expect(render(file)).not.toContain('card__caption');
    expect(render({ ...file, caption: '' })).not.toContain('card__caption');
  });

  it('uses the same bounded caption editor for files and images', () => {
    Object.assign(state, { kind: 'file', status: 'ready', editing: file.id, readOnly: false });
    for (const type of ['file', 'image'] as const) {
      const html = render({ ...file, type, caption: 'Call sheet' });
      expect(html).toContain('<textarea');
      expect(html).toContain('maxLength="2000"');
      expect(html).toContain('aria-label="board.caption.label"');
      expect(html).toContain('Call sheet</textarea>');
    }
  });

  it('never offers caption editing on read-only or locked cards', () => {
    Object.assign(state, { kind: 'file', status: 'ready', editing: file.id, readOnly: true });
    expect(render({ ...file, caption: 'Call sheet' })).not.toContain('<textarea');
    state.readOnly = false;
    const locked = render({ ...file, caption: 'Call sheet', locked: true });
    expect(locked).not.toContain('<textarea');
    expect(locked).toContain(
      '<span class="card__lock" role="img" aria-label="board.locked" data-ink-tooltip="board.locked">',
    );
    state.editing = null;
  });
});

describe('board cards', () => {
  const boardEl = {
    id: 'board_card_01',
    type: 'board' as const,
    boardId: 'b1',
    x: 0,
    y: 0,
    w: 240,
    h: 120,
    z: 'a0',
    parent: null,
    createdBy: null,
    createdAt: 0,
  };

  it('renders board title when not editing', () => {
    Object.assign(state, { editing: null, readOnly: false });
    const html = render(boardEl);
    expect(html).toContain('Location Scout');
    expect(html).toContain('board.types.board');
    expect(html).not.toContain('<input');
  });

  it('never offers renaming for read-only, locked or restricted child boards', () => {
    Object.assign(state, { editing: boardEl.id, readOnly: true });
    expect(render(boardEl)).not.toContain('<input');
    state.readOnly = false;
    expect(render({ ...boardEl, locked: true })).not.toContain('<input');
    for (const role of ['viewer', 'commenter']) {
      state.boards[0]!.myRole = role;
      expect(render(boardEl)).not.toContain('<input');
    }
    state.boards[0]!.myRole = 'editor';
    state.editing = null;
  });

  it('renders inline input when editing matches card id', () => {
    Object.assign(state, { editing: boardEl.id, readOnly: false });
    const html = render(boardEl);
    expect(html).toContain('<input');
    expect(html).toContain('class="card__inline-input card__title"');
    expect(html).toContain('value="Location Scout"');
    expect(html).toContain('aria-label="board.board.title"');
    state.editing = null;
  });
});

describe('scene headers', () => {
  it('keeps the slugline on its own line and the scene title under it', () => {
    Object.assign(state, { editing: null, readOnly: false });
    const html = render({
      ...file,
      id: 'scene_01',
      type: 'scene',
      number: '4',
      title: 'The platform',
      setting: 'ext',
      location: 'Central station',
      time: 'night',
    });
    expect(html).toContain('column__title--scene');
    expect(html).toMatch(
      /<span class="column__slug">film\.scene\.settings\.ext CENTRAL STATION – film\.scene\.times\.night<\/span><span class="column__name">The platform<\/span>/,
    );
  });
});

describe('video link cards', () => {
  it('renders video preview and metadata independently without losing their fields', () => {
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const link = {
      ...file,
      type: 'link' as const,
      url: 'https://youtu.be/yMnFHFf43Qg',
      title: 'Video title',
      description: 'Video description',
    };
    const preview = render({ ...link, showInfo: false, showPreview: true });
    expect(preview).toContain('data-play-link=');
    expect(preview).not.toContain('Video description');
    // Only the card's own name for screen readers (#825) says the title; nothing shows it.
    expect(preview).toContain('aria-label="board.types.link: Video title"');
    expect(preview.replace('aria-label="board.types.link: Video title"', '')).not.toContain(
      'Video title',
    );
    const info = render({ ...link, showInfo: true, showPreview: false });
    expect(info).not.toContain('data-play-link=');
    expect(info).toContain('Video description');
    vi.unstubAllGlobals();
  });
  it('fits content even for existing cards with an explicit oversized height and exposes a play button', () => {
    state.editing = null;
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const html = render({ ...file, type: 'link', url: 'https://youtu.be/yMnFHFf43Qg', h: 800 });
    expect(html).not.toContain('height:800');
    expect(html).toContain('data-play-link="file_caption_01"');
    expect(html).toContain('<button');
    expect(html).toContain('aria-label="board.menu.playLink"');
    vi.unstubAllGlobals();
  });
});

describe('file card family', () => {
  const ready = (asset: Record<string, unknown>, kind = 'file', showPreview?: boolean) => {
    Object.assign(state, { kind, status: 'ready', editing: null, readOnly: false, asset });
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const html = render({ ...file, showPreview });
    vi.unstubAllGlobals();
    state.asset = {};
    return html;
  };

  it.each(['psd', 'psb', 'procreate', 'sketch', 'afdesign', 'afphoto', 'ai'])(
    'shows %s in the design card family',
    (ext) => {
      const html = ready({
        filename: `poster.${ext}`,
        mime: ext === 'ai' ? 'application/pdf' : 'image/vnd.adobe.photoshop',
        size: 1024,
        exif: { LayerCount: 24 },
        width: 800,
        height: 600,
        variants: [{ size: '512', width: 512, height: 384, url: '/design-preview' }],
      });
      expect(html).toContain('fbadge--design');
      expect(html).toContain(`>${ext.toUpperCase()}</span>`);
      expect(html).toContain(`>.${ext}</span>`);
      expect(html).toContain('800×600');
      expect(html).toContain('board.file.layers:24');
      expect(html).toContain('src="/design-preview"');
      expect(html).toContain('fcard__preview--picture');
      expect(ready({ filename: `poster.${ext}`, variants: [] })).toContain(
        'fcard__tile fbadge--design',
      );
    },
  );

  it('keeps the extension visible and shows a PDF with its first page and page count', () => {
    const html = ready({
      filename: 'athlete-guide-2026.pdf',
      size: 9_000_000,
      pageCount: 24,
      width: 1448,
      height: 2048,
      variants: [{ size: '512', width: 362, height: 512, url: '/v/512' }],
    });
    expect(html).toContain('<span class="fcard__stem">athlete-guide-2026</span>');
    expect(html).toContain('<span class="fcard__ext">.pdf</span>');
    expect(html).toContain('<span class="fbadge fbadge--doc">PDF</span>');
    expect(html).toContain('9 MB · board.file.pages:24');
    expect(html).toContain('class="fcard__page"');
    expect(html).toContain('src="/v/512"');
  });

  it('falls back to the icon tile when a file has no preview', () => {
    const html = ready({ filename: 'consegna-cliente.zip', mime: 'application/zip' });
    expect(html).toContain('fcard__tile fbadge--generic');
    expect(html).toContain('>ZIP</span>');
    for (const [name, family] of [
      ['trattamento-v3.docx', 'text'],
      ['budget.xlsx', 'doc'],
      ['poster.psd', 'design'],
      ['set.glb', '3d'],
      ['Recoleta-Bold.otf', 'font'],
    ] as const) {
      expect(ready({ filename: name, mime: 'application/octet-stream' })).toContain(
        `fbadge fbadge--${family}`,
      );
    }
  });

  it('hides only uploaded video previews and preserves other file previews and metadata', () => {
    const video = ready(
      {
        kind: 'video',
        mime: 'video/mp4',
        filename: 'take.mp4',
        variants: [{ size: '512', width: 512, height: 288, url: '/poster' }],
      },
      'video',
      false,
    );
    expect(video).not.toContain('fcard__preview');
    expect(video).toContain('take');
    const pdf = ready(
      {
        mime: 'application/pdf',
        filename: 'script.pdf',
        variants: [{ size: '512', width: 512, height: 700, url: '/page' }],
      },
      'file',
      false,
    );
    expect(pdf).toContain('fcard__preview--page');
  });
  it('shows a ProRes video with poster, play, duration, resolution and frame rate', () => {
    const html = ready(
      {
        kind: 'video',
        mime: 'video/quicktime',
        filename: 'intervista-A001.mov',
        size: 3_800_000_000,
        width: 3840,
        height: 2160,
        durationMs: 134_000,
        videoCodec: 'prores',
        frameRate: 25,
        proxy: { status: 'ready', progress: 100, url: '/p', mime: 'video/mp4' },
        variants: [{ size: '512', width: 512, height: 288, url: '/poster' }],
      },
      'video',
    );
    expect(html).toContain('<span class="fbadge fbadge--video">PRORES</span>');
    expect(html).toContain('3.8 GB · 4K · 25 fps');
    expect(html).toContain('<button type="button" class="card__play fcard__play"');
    expect(html).toContain('<span class="card__duration">2:14</span>');
    expect(html).toContain('src="/poster"');
  });

  it('says how far the playable copy is instead of offering to play it', () => {
    const html = ready(
      {
        kind: 'video',
        mime: 'application/mxf',
        filename: 'drone-B014.mxf',
        width: 6144,
        height: 3456,
        durationMs: 60_000,
        videoCodec: 'dnxhd',
        proxy: { status: 'processing', progress: 42, url: null, mime: 'video/mp4' },
      },
      'video',
    );
    expect(html).toContain('board.file.preparing');
    expect(html).toContain('transform:scaleX(0.42)');
    expect(html).toContain('42%</span>');
    expect(html).not.toContain('fcard__play');
    expect(html).not.toContain('card__duration');
    expect(html).toContain('<span class="fbadge fbadge--video">MXF</span>');
    expect(html).toContain('DNxHD · 6K');
  });

  it('shows a video offered only live as playable, without rungs being made', () => {
    const rung = (name: string, over: Record<string, unknown> = {}) => ({
      name,
      status: 'queued',
      progress: null,
      width: null,
      height: null,
      bitrate: null,
      size: null,
      url: null,
      live: true,
      ...over,
    });
    const video = (renditions: unknown[]) =>
      ready(
        {
          kind: 'video',
          mime: 'video/mp4',
          filename: 'drone-4k.mp4',
          width: 3840,
          height: 2160,
          durationMs: 60_000,
          proxy: { status: 'skipped', progress: null, url: null, mime: 'video/mp4' },
          playback: { hls: '/api/v1/assets/a/hls/master.m3u8?v=1-l', original: false, renditions },
        },
        'video',
      );
    const liveOnly = video(['480', '720', '1080'].map((n) => rung(n, { liveOnly: true })));
    expect(liveOnly).toContain('<button type="button" class="card__play fcard__play"');
    expect(liveOnly).toContain('<span class="card__duration">1:00</span>');
    expect(liveOnly).not.toContain('fcard__prep');
    expect(liveOnly).not.toContain('board.file.live.liveNowText');
    // Live while its copy is made (mockup of decision 0128): the rungs and "al volo" stay.
    const making = video([rung('480', { status: 'processing', progress: 30 })]);
    expect(making).toContain('board.file.watchable');
    expect(making).toContain('board.file.live.liveNowText');
    expect(making).toContain('fcard__rungs');
  });

  it.each(['skipped', 'failed'] as const)(
    'shows unavailable instead of a play button for a %s MKV copy',
    (status) => {
      const html = ready(
        {
          kind: 'video',
          mime: 'video/x-matroska',
          filename: 'trailer.mkv',
          proxy: { status, progress: null, url: null, mime: 'video/mp4' },
        },
        'video',
      );
      expect(html).toContain('board.file.unavailable');
      expect(html).not.toContain('fcard__play');
      expect(html).not.toContain('fcard__bar');
    },
  );

  it('plays audio with the themed mini player', () => {
    const html = ready(
      {
        kind: 'audio',
        mime: 'audio/mp4',
        filename: 'nota-vocale-regista.m4a',
        durationMs: 92_000,
      },
      'audio',
    );
    expect(html).toContain('class="fcard__player"');
    expect(html).toMatch(
      /<audio src="\/api\/v1\/assets\/asset-id\/file" preload="metadata" hidden/,
    );
    expect(html).not.toContain('controls');
    expect(html).toContain('0:00 / 1:32');
    expect(html).toContain('<span class="fbadge fbadge--audio">M4A</span>');
    expect(html).toContain('1:32');
  });

  it('marks failed and processing files', () => {
    expect(ready({ status: 'failed', filename: 'broken.pdf' })).toContain('fcard fcard--failed');
    expect(ready({ status: 'failed', filename: 'broken.pdf' })).toContain('board.image.failed');
    const processing = ready({ status: 'processing', filename: 'slow.pdf' });
    expect(processing).toContain('fcard fcard--processing');
    expect(processing).toContain('board.image.processing');
    Object.assign(state, { status: 'missing' });
    expect(render(file)).toContain('fcard fcard--failed');
    expect(render(file)).toContain('board.file.missing');
    Object.assign(state, { status: 'loading', progress: 0.65 });
    expect(render(file)).toContain(
      'role="progressbar" aria-label="board.file.uploading:65" aria-valuenow="65"',
    );
    state.progress = null;
  });

  it('shows no processing label over the upload bar of a video', () => {
    state.progress = 0.2;
    const html = ready({ kind: 'video', mime: 'video/quicktime', filename: 'clip.mov' });
    state.progress = null;
    expect(html).toContain('board.file.uploading:20');
    expect(html).not.toContain('board.image.processing');
  });

  it('draws no loading label on an image seen from far, until its file is known', () => {
    const at = (scale: number, fields: object = {}) =>
      renderToStaticMarkup(
        <GuestModeContext.Provider value={true}>
          <ScaleContext.Provider value={scale}>
            <Card element={{ ...file, type: 'image', ...fields } as Element} selected={false} />
          </ScaleContext.Provider>
        </GuestModeContext.Provider>,
      );
    Object.assign(state, { kind: 'image', status: 'loading' });
    expect(at(0.25)).toContain('card__media');
    expect(at(0.25)).not.toContain('board.image.processing');
    expect(at(0.5)).toContain('board.image.processing');
    expect(at(0.25, { parent: 'unsorted' })).toContain('board.image.processing');
    state.progress = 0.2;
    expect(at(0.25)).toContain('board.image.processing');
    state.progress = null;
    Object.assign(state, { status: 'ready', asset: { status: 'processing' } });
    expect(at(0.25)).toContain('board.image.processing');
    Object.assign(state, { status: 'missing', asset: {} });
    expect(at(0.25)).toContain('board.image.failed');
  });

  it('replaces a local image with the ready server thumbnail for file and image cards', () => {
    Object.assign(state, {
      kind: 'image',
      status: 'ready',
      preview: 'blob:unsupported-raw',
      asset: {
        mime: 'image/x-nikon-nef',
        filename: 'sample.NEF',
        status: 'ready',
        variants: [{ size: '256', width: 256, height: 170, url: '/processed' }],
      },
    });
    for (const type of ['file', 'image'] as const) {
      const html = render({ ...file, type });
      expect(html).toContain('src="/processed"');
      expect(html).not.toContain('blob:unsupported-raw');
    }
    state.preview = null;
    state.asset = {};
  });

  it('gives camera RAW images a RAW badge with camera and exposure', () => {
    const exif = { Make: 'FUJIFILM', Model: 'X-T5', FNumber: 2, ExposureTime: 1 / 250 };
    const raw = {
      kind: 'image',
      mime: 'image/x-fuji-raf',
      filename: 'DSCF4417.RAF',
      size: 33_000_000,
      width: 6240,
      height: 4160,
      exif,
      variants: [{ size: '512', width: 512, height: 341, url: '/raw-preview' }],
    };
    const asFile = ready(raw, 'image');
    expect(asFile).toContain('<span class="fbadge fbadge--image">RAW</span>');
    expect(asFile).toContain('33 MB · X-T5 · f/2 · 1/250');
    expect(asFile).toContain('src="/raw-preview"');
    Object.assign(state, { kind: 'image', status: 'ready', asset: raw });
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const asImage = render({ ...file, type: 'image' });
    vi.unstubAllGlobals();
    expect(asImage).toContain('<span class="fbadge fbadge--image">RAW</span>');
    expect(asImage).toContain('X-T5 · f/2 · 1/250');
    // Plain photos keep their caption-only look.
    Object.assign(state, { asset: { ...raw, mime: 'image/jpeg', filename: 'bosco.jpg' } });
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    expect(render({ ...file, type: 'image' })).not.toContain('fbadge');
    vi.unstubAllGlobals();
    state.asset = {};
  });
});

describe('board elements (#307, #318, #322)', () => {
  const at = { x: 0, y: 0, w: 240, z: 'a0', parent: null, createdBy: null, createdAt: 0 };
  const note = (id: string) =>
    ({ ...at, id, type: 'color', hex: '#56CCF2', parent: 'column_0001' }) as Element;

  it('marks a coloured column and counts what it holds under the title', () => {
    Object.assign(state, { editing: null, readOnly: false });
    // Collapsed: the count stays in the header without drawing the cards.
    const column = {
      ...at,
      id: 'column_0001',
      type: 'column',
      title: 'Da fare',
      color: 'green',
      collapsed: true,
    };
    const html = renderToStaticMarkup(
      <Card
        element={column as Element}
        selected={false}
        childrenOf={[note('note_00001'), note('note_00002'), { ...file, parent: 'column_0001' }]}
      />,
    );
    expect(html).toContain('card--accent-green');
    expect(html).toContain('board.count.cards:2 · board.count.files:1');
  });

  it('shows the icon of the target board and its counts on a board card', () => {
    Object.assign(state, {
      boards: [
        {
          id: 'b1',
          title: 'Aereo',
          kind: 'board',
          myRole: 'editor',
          icon: { shape: 'star', color: 'orange' },
        },
      ],
      boardCounts: new Map([
        [
          'b1',
          {
            boardId: 'b1',
            elementCount: 9,
            frameCount: 0,
            framesToShoot: 0,
            cardCount: 6,
            fileCount: 3,
            boardCount: 0,
          },
        ],
      ]),
    });
    const html = render({ ...at, id: 'board_00001', type: 'board', boardId: 'b1' } as Element);
    expect(html).toContain('--board-bg:var(--ink-tag-orange-bg)');
    expect(html).toContain('<svg');
    expect(html).toContain('board.count.cards:6 · board.count.files:3');
  });

  it('draws a section heading as text, with a placeholder while empty', () => {
    const section = { ...at, id: 'section_001', type: 'section', w: 640 } as const;
    expect(render({ ...section, title: 'Sequenza 1' } as Element)).toContain('Sequenza 1');
    expect(render({ ...section, title: '' } as Element)).toContain('is-empty');
    expect(render({ ...section, title: 'Legacy' } as Element)).toContain(
      'font-size:20px;font-weight:600',
    );
    const styled = render({
      ...section,
      title: 'New',
      size: 'L',
      bold: false,
      italic: true,
      align: 'right',
      color: 'teal',
      line: false,
    } as Element);
    expect(styled).toContain('font-size:34px;font-weight:400;font-style:italic;text-align:right');
    expect(styled).toContain('var(--ink-tag-teal)');
    expect(styled).not.toContain('has-background');
    expect(render({ ...section, title: 'Tinted', background: 'teal' } as Element)).toContain(
      'background-color:var(--ink-tag-teal-bg)',
    );
    expect(render({ ...section, title: 'Black', background: 'black' } as Element)).toContain(
      'has-surface ink-dark',
    );
  });
});

describe('Vimeo and Instagram link cards', () => {
  it('plays Vimeo in the card like YouTube, behind the same play button', () => {
    state.editing = null;
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const html = render({ ...file, type: 'link', url: 'https://vimeo.com/123456' });
    expect(html).toContain('data-play-link="file_caption_01"');
    expect(html).not.toContain('<iframe');
    vi.unstubAllGlobals();
  });

  it('shows an Instagram post as a thumbnail with a badge and a play button, and loads nothing', () => {
    state.editing = null;
    state.status = 'ready';
    state.asset = { variants: [{ url: '/thumb.jpg' }] };
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const html = render({
      ...file,
      type: 'link',
      url: 'https://www.instagram.com/reel/C1abc/',
      imageAssetId: 'asset-id',
    });
    expect(html).toContain('board.menu.instagram');
    expect(html).toContain('data-play-link="file_caption_01"');
    expect(html).not.toContain('instagram.com/reel/C1abc/embed');
    expect(html).not.toContain('<iframe');
    state.asset = {};
    vi.unstubAllGlobals();
  });
});

describe('natural height (#27)', () => {
  it('measures the content at the given width with no height, then puts the card back', () => {
    const style = { width: '360px', height: '90px' };
    let seen = '';
    const card = {
      style,
      get offsetHeight() {
        seen = `${style.width} ${style.height}`;
        return 178;
      },
    } as unknown as HTMLElement;
    expect(naturalHeight(card, 160)).toBe(178);
    expect(seen).toBe('160px auto');
    expect(style).toEqual({ width: '360px', height: '90px' });
  });
});
