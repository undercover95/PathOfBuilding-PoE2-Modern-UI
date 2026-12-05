export type TreeNode = {
  id: number;
  x: number;
  y: number;
  type: "Normal" | "Notable" | "Keystone" | "Socket" | "ClassStart" | "AscendClassStart";
  name: string;
  stats: string[];
  asc?: string;
  attr?: boolean;
  cx: number;
  cy: number;
  o: number;
  g: number;
  // art (names resolve through /tree-art/<version>/manifest.json); sizes are half-extents in world units
  icon?: string;
  size?: number;
  frame?: { alloc: string; path: string; unalloc: string };
  frameSize?: number;
  effect?: string;
  effectSize?: number;
};

type ClassArt = {
  image: string; x: number; y: number; w: number; h: number;
  centre?: number; active?: number; startNodeId: number; ascImages: Record<string, string>;
};
type AscendancyArt = { name: string; image: string; x: number; y: number; w: number; h: number; replace?: string; replaceBy?: string };

export type TreeData = {
  version: string;
  nodes: TreeNode[];
  edges: [number, number, number][]; // from, to, signed curve radius (0 = none)
  classes: { id: number; name: string; ascendancies: { id: number; name: string }[] }[];
  art: { classes: Record<string, ClassArt>; ascendancies: AscendancyArt[] };
};

export type TreeState = {
  version: string;
  classId: number;
  ascendClassId: number;
  ascendancyName?: string;
  alloc: number[];
  overrides: Record<string, { name: string; icon: string }> | [];
  used: number;
  ascUsed: number;
};

// Fallback radii (world units) used while art loads and when zoomed far out.
const RADIUS: Record<TreeNode["type"], number> = {
  Normal: 26, Notable: 42, Keystone: 62, Socket: 46, ClassStart: 90, AscendClassStart: 34,
};
const RING: Partial<Record<TreeNode["type"], string>> = {
  Notable: "#d9b46a", Keystone: "#e07a5f", Socket: "#5fb3e0", ClassStart: "#ffffff", AscendClassStart: "#b48ee0",
};
const GOLD = "#c8a45a";
const ICON_MIN_PX = 3; // below this on-screen radius, draw dots instead of sprites

/** Loads converted tree sprites on demand; calls back when one arrives so the view can redraw. */
class Sprites {
  private manifest: Record<string, string> = {};
  private images = new Map<string, HTMLImageElement>();
  private base = "";
  constructor(private onLoad: () => void) { }

  async use(version: string) {
    this.base = `/tree-art/${version}/`;
    this.images.clear();
    try {
      this.manifest = await (await fetch(this.base + "manifest.json")).json();
    } catch {
      this.manifest = {}; // art not generated: the view falls back to plain shapes
      console.warn(`no tree art for ${version}; run tools/tree-art (see app/README.md)`);
    }
    this.onLoad();
  }

  get(name?: string): HTMLImageElement | undefined {
    if (!name) return;
    let img = this.images.get(name);
    if (!img) {
      const file = this.manifest[name];
      if (!file) return;
      img = new Image();
      img.onload = this.onLoad;
      img.src = this.base + file;
      this.images.set(name, img);
    }
    return img.complete && img.naturalWidth ? img : undefined;
  }
}

/** Canvas 2D passive tree: drag to pan, wheel to zoom, click a node to toggle it. Draw order follows PoB's PassiveTreeView. */
export class TreeView {
  private ctx: CanvasRenderingContext2D;
  private data?: TreeData;
  private ascArt?: AscendancyArt;
  private nodes: TreeNode[] = [];
  private byId = new Map<number, TreeNode>();
  private edges: [TreeNode, TreeNode, number][] = [];
  private state?: TreeState;
  private alloc = new Set<number>();
  private hover?: TreeNode;
  private suggested = new Set<number>(); // a suggested path, ringed in green
  private lastPointer?: MouseEvent;
  private sprites = new Sprites(() => this.redraw());
  // view transform: screen = world * scale + offset (CSS pixels)
  private scale = 0.02;
  private ox = 0;
  private oy = 0;
  private frame = 0;
  private drag?: { x: number; y: number; moved: boolean };
  // the view keeps re-fitting on resize (window maximise, tab shown) until the user pans or zooms
  private userMoved = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private tooltip: HTMLElement,
    private onToggle: (node: TreeNode) => void,
    private still = false, // a fixed picture with hover cards: no panning, zooming or allocating
  ) {
    this.ctx = canvas.getContext("2d")!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    if (still) {
      canvas.addEventListener("pointermove", (e) => this.setHover(this.pick(e), e));
      canvas.addEventListener("pointerleave", () => this.setHover(undefined));
      return;
    }

    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, y: e.clientY, moved: false };
    });
    canvas.addEventListener("pointermove", (e) => {
      if (this.drag) {
        const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
        if (this.drag.moved || Math.hypot(dx, dy) > 4) {
          this.drag = { x: e.clientX, y: e.clientY, moved: true };
          this.ox += dx;
          this.oy += dy;
          this.userMoved = true;
          this.setHover(undefined, e);
          this.redraw();
        }
        return;
      }
      this.setHover(this.pick(e), e);
    });
    canvas.addEventListener("pointerup", (e) => {
      const wasClick = this.drag && !this.drag.moved;
      this.drag = undefined;
      const node = wasClick ? this.pick(e) : undefined;
      if (node) this.onToggle(node);
    });
    canvas.addEventListener("pointerleave", () => this.setHover(undefined));
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const { x, y } = this.local(e);
      const k = Math.exp(-e.deltaY * 0.0015);
      const next = Math.min(0.6, Math.max(0.008, this.scale * k));
      // keep the world point under the cursor fixed
      this.ox = x - ((x - this.ox) * next) / this.scale;
      this.oy = y - ((y - this.oy) * next) / this.scale;
      this.scale = next;
      this.userMoved = true;
      this.redraw();
    }, { passive: false });
  }

  setData(data: TreeData) {
    this.data = data;
    this.layout();
    this.sprites.use(data.version);
    this.fit();
  }

  /** As in game: only the chosen ascendancy is shown, moved to the middle of the tree. */
  private layout() {
    const data = this.data;
    if (!data) return;
    const name = this.state?.ascendancyName;
    const art = data.art.ascendancies.find((a) => a.name === name);
    const mid = data.art.classes[String(this.state?.classId)];
    const dx = art && mid ? mid.x - art.x : 0, dy = art && mid ? mid.y - art.y : 0;
    this.ascArt = art && { ...art, x: art.x + dx, y: art.y + dy };
    this.nodes = data.nodes
      .filter((n) => !n.asc || n.asc === (art?.replace ?? name)) // a variant (Abyssal Lich) uses its base's nodes
      .map((n) => (n.asc ? { ...n, x: n.x + dx, y: n.y + dy, cx: n.cx + dx, cy: n.cy + dy } : n));
    this.byId = new Map(this.nodes.map((n) => [n.id, n]));
    this.edges = data.edges
      .map(([a, b, r]) => [this.byId.get(a), this.byId.get(b), r ?? 0] as [TreeNode, TreeNode, number])
      .filter(([a, b]) => a && b);
    this.hover = undefined;
  }

  highlight(ids: number[] = []) {
    this.suggested = new Set(ids);
    this.redraw();
  }

  setState(state: TreeState) {
    this.suggested.clear();
    const moved = state.classId !== this.state?.classId || state.ascendancyName !== this.state?.ascendancyName;
    this.state = state;
    this.alloc = new Set(state.alloc);
    if (moved) this.layout();
    this.setHover(moved ? undefined : this.hover, this.lastPointer); // refresh tooltip hint (allocate ↔ deallocate)
    if (this.still) this.fit();
    this.redraw();
  }

  /** Zoom to show the whole tree, and keep it fitted on later resizes until the user moves the view. */
  fit() {
    this.userMoved = false;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h || !this.nodes.length) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y);
    }
    const art = this.still ? this.ascArt : undefined; // the round backdrop is wider than its nodes
    if (art) [minX, maxX, minY, maxY] = [art.x - art.w, art.x + art.w, art.y - art.h, art.y + art.h];
    this.scale = 0.95 * Math.min(w / (maxX - minX), h / (maxY - minY));
    this.ox = w / 2 - ((minX + maxX) / 2) * this.scale;
    this.oy = h / 2 - ((minY + maxY) / 2) * this.scale;
    this.redraw();
  }

  private resize() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.canvas.clientWidth * dpr);
    this.canvas.height = Math.round(this.canvas.clientHeight * dpr);
    if (!this.userMoved) this.fit();
    else this.redraw();
  }

  private local(e: MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private override(n: TreeNode) {
    return this.alloc.has(n.id) ? (this.state?.overrides as Record<string, { name: string; icon: string }> | undefined)?.[String(n.id)] : undefined;
  }

  private pick(e: MouseEvent): TreeNode | undefined {
    const { x, y } = this.local(e);
    const wx = (x - this.ox) / this.scale, wy = (y - this.oy) / this.scale;
    let best: TreeNode | undefined, bestD = Infinity;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - wx, n.y - wy);
      const reach = Math.max(n.frameSize ?? RADIUS[n.type], 8 / this.scale); // at least 8px hit area when zoomed out
      if (d < reach && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  private setHover(node: TreeNode | undefined, e?: MouseEvent) {
    this.lastPointer = e;
    if (node !== this.hover) {
      this.hover = node;
      this.canvas.style.cursor = this.still ? "default" : node ? "pointer" : "grab";
      this.redraw();
    }
    const tip = this.tooltip;
    if (!node || !e) {
      tip.hidden = true;
      return;
    }
    const override = node.attr ? this.override(node) : undefined;
    tip.replaceChildren();
    const h = document.createElement("strong");
    h.textContent = override ? `${node.name} (${override.name})` : node.name;
    const meta = document.createElement("div");
    meta.className = "muted";
    meta.textContent = [node.type === "Normal" ? "Passive" : node.type, node.asc].filter(Boolean).join(" · ");
    tip.append(h, meta);
    for (const line of node.stats) {
      const p = document.createElement("div");
      p.textContent = line;
      tip.append(p);
    }
    const hint = document.createElement("div");
    hint.className = "muted hint";
    hint.textContent = this.alloc.has(node.id) ? "Click to deallocate" : "Click to allocate path";
    if (!this.still) tip.append(hint);
    const { x, y } = this.local(e);
    tip.style.left = `${x + 16}px`;
    tip.style.top = `${y + 16}px`;
    tip.hidden = false;
  }

  private redraw() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  /** Draw an image centred at (x, y) with half-extents (hw, hh), like PoB's DrawAsset. */
  private blit(img: HTMLImageElement, x: number, y: number, hw: number, hh = hw) {
    this.ctx.drawImage(img, x - hw, y - hh, hw * 2, hh * 2);
  }

  private draw() {
    this.frame = 0;
    const { ctx, canvas, scale } = this;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, this.ox * dpr, this.oy * dpr);

    // visible world rect, padded by the largest sprite half-extent, for culling
    const pad = 400;
    const vx0 = -this.ox / scale - pad, vy0 = -this.oy / scale - pad;
    const vx1 = (canvas.clientWidth - this.ox) / scale + pad, vy1 = (canvas.clientHeight - this.oy) / scale + pad;
    const visible = (x: number, y: number, r = 0) => x + r > vx0 && x - r < vx1 && y + r > vy0 && y - r < vy1;

    this.drawBackgrounds(visible);

    // connectors: inactive first, allocated on top
    const px = 1 / scale; // one CSS pixel in world units
    for (const pass of [false, true]) {
      ctx.beginPath();
      for (const [a, b, r] of this.edges) {
        if ((this.alloc.has(a.id) && this.alloc.has(b.id)) !== pass) continue;
        if (!visible(a.x, a.y) && !visible(b.x, b.y)) continue;
        this.edgePath(a, b, r);
      }
      ctx.lineWidth = Math.max(pass ? 12 : 7, (pass ? 2.5 : 1) * px);
      ctx.strokeStyle = pass ? "#e0bf6e" : "#4d473c";
      ctx.stroke();
    }

    const detailed = (n: TreeNode) => (n.size ?? RADIUS[n.type]) * scale >= ICON_MIN_PX;

    // notable/keystone glow underneath: full when allocated, faint otherwise (PassiveTreeView uses 0.15 alpha)
    for (const n of this.nodes) {
      if (!n.effect || !n.effectSize || !visible(n.x, n.y, n.effectSize) || !detailed(n)) continue;
      const img = this.sprites.get(n.effect);
      if (!img) continue;
      ctx.globalAlpha = this.alloc.has(n.id) ? 1 : 0.15;
      this.blit(img, n.x, n.y, n.effectSize);
    }
    ctx.globalAlpha = 1;

    for (const n of this.nodes) {
      if (!visible(n.x, n.y)) continue;
      const on = this.alloc.has(n.id);
      const icon = detailed(n) ? this.sprites.get(this.override(n)?.icon ?? n.icon) : undefined;
      const state = on || n === this.hover ? "alloc" : "unalloc"; // PoB shows hovered nodes as allocated
      const frame = detailed(n) && n.frame ? this.sprites.get(n.frame[state]) : undefined;

      if (!icon && !frame) {
        // PoB draws no art for class starts (the lit centre ring marks them); keep a dot only while art is missing
        if (n.type !== "ClassStart" || !this.sprites.get("BGTree") || n === this.hover) this.drawDot(n, on, px);
        continue;
      }
      if (icon && n.size) {
        // PoB tints unallocated icons half-grey; alpha over the dark backdrop reads the same
        ctx.globalAlpha = on ? 1 : 0.5;
        this.blit(icon, n.x, n.y, n.size);
      }
      if (frame && n.frameSize) {
        ctx.globalAlpha = 1;
        this.blit(frame, n.x, n.y, n.frameSize);
      }
      ctx.globalAlpha = 1;
    }

    if (!this.suggested.size) return;
    ctx.beginPath();
    for (const [a, b, r] of this.edges) {
      const [s, t] = [this.suggested.has(a.id), this.suggested.has(b.id)];
      if ((s && (t || this.alloc.has(b.id))) || (t && this.alloc.has(a.id))) this.edgePath(a, b, r);
    }
    for (const id of this.suggested) {
      const n = this.byId.get(id);
      if (!n) continue;
      const radius = Math.max(n.frameSize ?? RADIUS[n.type], 6 * px);
      ctx.moveTo(n.x + radius, n.y);
      ctx.arc(n.x, n.y, radius, 0, Math.PI * 2);
    }
    ctx.lineWidth = Math.max(14, 3 * px);
    ctx.strokeStyle = "#7fd17f";
    ctx.stroke();
  }

  private drawBackgrounds(visible: (x: number, y: number, r?: number) => boolean) {
    const { ctx, data, state } = this;
    if (!data || !state) return;
    const cls = data.art.classes[String(state.classId)];
    if (cls) {
      const art = this.sprites.get(state.ascendClassId ? cls.ascImages[String(state.ascendClassId)] ?? cls.image : cls.image);
      if (art) this.blit(art, cls.x, cls.y, cls.w, cls.h);
      const start = this.byId.get(cls.startNodeId);
      const active = this.sprites.get("BGTreeActive");
      if (active && cls.active && start) {
        // the lit segment of the centre ring points at the class start (DrawQuadAndRotate)
        ctx.save();
        ctx.translate(cls.x, cls.y);
        ctx.rotate(Math.PI / 2 + Math.atan2(start.y - cls.y, start.x - cls.x));
        this.blit(active, 0, 0, cls.active);
        ctx.restore();
      }
      const centre = this.sprites.get("BGTree");
      if (centre && cls.centre) this.blit(centre, cls.x, cls.y, cls.centre);
    }
    const a = this.ascArt;
    const img = a && visible(a.x, a.y, a.w) ? this.sprites.get(a.image) : undefined;
    if (a && img) this.blit(img, a.x, a.y, a.w, a.h);
  }

  /** Plain-shape node, used when zoomed far out or before sprites load. */
  private drawDot(n: TreeNode, on: boolean, px: number) {
    const ctx = this.ctx;
    const r = Math.max(RADIUS[n.type], (n.type === "Normal" ? 1.5 : 2.5) * px);
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fillStyle = on ? GOLD : "#232834";
    ctx.fill();
    ctx.lineWidth = Math.max(r * 0.22, px);
    ctx.strokeStyle = n === this.hover ? "#ffffff" : on ? "#f3dca0" : RING[n.type] ?? "#5a6273";
    ctx.stroke();
  }

  /**
   * Links with their own radius curve around a centre beside them (PoB's BuildConnector); same-group,
   * same-orbit links are arcs around the group centre; everything else is straight.
   */
  private edgePath(a: TreeNode, b: TreeNode, radius = 0) {
    const ctx = this.ctx;
    const dx = b.x - a.x, dy = b.y - a.y, dist = Math.hypot(dx, dy);
    if (radius && dist < Math.abs(radius) * 2) {
      const perp = Math.sqrt(radius * radius - (dist * dist) / 4) * Math.sign(radius);
      const cx = a.x + dx / 2 + perp * (dy / dist), cy = a.y + dy / 2 - perp * (dx / dist);
      const a1 = Math.atan2(a.y - cy, a.x - cx);
      let d = Math.atan2(b.y - cy, b.x - cx) - a1;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      ctx.moveTo(a.x, a.y);
      ctx.arc(cx, cy, Math.abs(radius), a1, a1 + d, d < 0);
    } else if (a.g === b.g && a.o === b.o && a.o > 0) {
      const r = Math.hypot(a.x - a.cx, a.y - a.cy);
      const a1 = Math.atan2(a.y - a.cy, a.x - a.cx);
      let d = Math.atan2(b.y - a.cy, b.x - a.cx) - a1;
      d = Math.atan2(Math.sin(d), Math.cos(d)); // shortest way round
      ctx.moveTo(a.x, a.y);
      ctx.arc(a.cx, a.cy, r, a1, a1 + d, d < 0);
    } else {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
  }
}
