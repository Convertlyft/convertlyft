import { Activity, Constant, Heatmap, Setting, ScrollMapInfo, PlaybackState } from "@clarity-types/visualize";
import { Data } from "clarity-js";
import { LayoutHelper } from "./layout";
// Convertlyft (CVL-388): the click-map dot size (tested in packages/tracker/tests/rec-heat.test.ts).
import { dotScale as cvlDotScale } from "../../../src/rec-heat";
const dotScale = (a: number, k: number): number => cvlDotScale(a, k, Setting.Radius, Setting.MinDot);
// Convertlyft (CVL-473): the <img> that shows the canvas's bitmap (the clarity- prefix keeps visible() from hitting it).
const HeatmapImage = "clarity-heatmap-image";
// [removed when published: a note that named a real site or a private business detail]
const CanvasMaxSide = 32767;
// Convertlyft (CVL-517): a scroll or resize redraws once the view has been still this long (Clarity: 30 ms after each
// step, a full-screen getImageData/putImageData plus a PNG encode per wheel step).
const RedrawSettle = 150;

export class HeatmapHelper {
    static COLORS = ["blue", "cyan", "lime", "yellow", "red"];
    data: Activity = null;
    scrollData: ScrollMapInfo[] = null;
    max: number = null;
    offscreenRing: HTMLCanvasElement = null;
    gradientPixels: ImageData = null;
    timeout = null;
    observer: ResizeObserver = null;
    state: PlaybackState = null;
    layout: LayoutHelper = null;
    scrollAvgFold: number = null;
    addScrollMakers: boolean = false;
    // Convertlyft (CVL-517): the view the map was last drawn for; a redraw for the same view is skipped.
    drawnView: string = null;
    // Convertlyft (CVL-517): a box inside the page scrolled since the last draw (the window's view key cannot see it).
    innerScroll: boolean = false;

    constructor(state: PlaybackState, layout: LayoutHelper) {
        this.state = state;
        this.layout = layout;
    }
    
    public reset = (): void => {
        this.data = null;
        this.scrollData = null;
        this.max = null;
        this.offscreenRing = null;
        this.gradientPixels = null;
        // Convertlyft (CVL-517): a redraw still pending must not run on the next page's data (it was only forgotten).
        if (this.timeout) { clearTimeout(this.timeout); }
        this.timeout = null;
        this.drawnView = null;
        this.innerScroll = false;

        // Reset resize observer
        if (this.observer) {
            this.observer.disconnect();
            this.observer = null;
        }

        // Remove scroll and resize event listeners
        if (this.state && this.state.window) {
            let win = this.state.window;
            win.removeEventListener("scroll", this.redraw, { capture: true });
            win.removeEventListener("resize", this.redraw, { capture: true });
        }
    }

    public clear = () : void => {
        let doc = this.state.window.document;
        let win = this.state.window;
        let canvas = doc.getElementById(Constant.HeatmapCanvas) as HTMLCanvasElement;
        let de = doc.documentElement;
        if (canvas) {
            canvas.width = de.clientWidth;
            canvas.height = de.clientHeight;
            canvas.style.left = win.pageXOffset + Constant.Pixel;
            canvas.style.top = win.pageYOffset + Constant.Pixel;
            canvas.getContext(Constant.Context).clearRect(0, 0, canvas.width, canvas.height);
        }
        let img = doc.getElementById(HeatmapImage);
        if (img) { img.parentNode.removeChild(img); }
        this.reset();
    }

    public scroll = (activity: ScrollMapInfo[], avgFold: number, addMarkers: boolean): void => {
        this.scrollData = this.scrollData || activity;
        this.scrollAvgFold = avgFold != null ? avgFold : this.scrollAvgFold;
        this.addScrollMakers = addMarkers != null ? addMarkers : this.addScrollMakers;

        let canvas = this.overlay();
        let context = canvas.getContext(Constant.Context);
        let doc = this.state.window.document;
        var body = doc.body;
        var de = doc.documentElement;
        var height = Math.max( body.scrollHeight, body.offsetHeight, 
            de.clientHeight, de.scrollHeight, de.offsetHeight );
        canvas.height = Math.min(height, Setting.ScrollCanvasMaxHeight, CanvasMaxSide);
        canvas.style.top = 0 + Constant.Pixel;
        if (canvas.width > 0 && canvas.height > 0) {
            if (this.scrollData) {
                const grd = context.createLinearGradient(0, 0, 0, canvas.height);
                for (const currentCombination of this.scrollData) {
                    const huePercentView = 1 - (currentCombination.cumulativeSum / this.scrollData[0].cumulativeSum);
                    const percentView = (currentCombination.scrollReachY / 100) * (height / canvas.height);
                    const hue = huePercentView * Setting.MaxHue;
                    if (percentView <= 1) {
                        grd.addColorStop(percentView, `hsla(${hue}, 100%, 50%, 0.6)`);
                    }
                }

                // Fill with gradient
                context.fillStyle = grd;
                context.fillRect(0, 0, canvas.width, canvas.height);
                if (this.addScrollMakers) {
                    this.addInfoMarkers(context, this.scrollData, canvas.width, height, this.scrollAvgFold);
                }
            }
        };
        this.show(canvas);
    }

    // [removed when published: a note that named a real site or a private business detail]
    private addInfoMarkers = (context: CanvasRenderingContext2D, scrollMapInfo: ScrollMapInfo[], width: number, height: number, avgFold: number): void => {
        this.addMarker(context, width, Constant.AverageFold, avgFold, Setting.MarkerMediumWidth);
        const markers = [75, 50, 25];
        for (const marker of markers) {
            const closest = scrollMapInfo.reduce((prev: ScrollMapInfo, curr: ScrollMapInfo): ScrollMapInfo => {
                return ((Math.abs(curr.percUsers - marker)) < (Math.abs(prev.percUsers - marker)) ? curr : prev);
            });
            if (closest.percUsers >= marker - Setting.MarkerRange && closest.percUsers <= marker + Setting.MarkerRange) {
                const markerLine = (closest.scrollReachY / 100) * height;
                this.addMarker(context, width, `${marker}%`, markerLine, Setting.MarkerSmallWidth);
            }
        }
    }

    private addMarker = (context: CanvasRenderingContext2D, heatmapWidth: number, label: string, markerY: number, markerWidth: number): void => {
        context.beginPath();
        context.moveTo(0, markerY);
        context.lineTo(heatmapWidth, markerY);
        context.setLineDash([2, 2]);
        context.lineWidth = Setting.MarkerLineHeight;
        context.strokeStyle = Setting.MarkerColor;
        context.stroke();
        context.fillStyle = Setting.CanvasTextColor;
        context.fillRect(0, (markerY - Setting.MarkerHeight / 2), markerWidth, Setting.MarkerHeight);
        context.fillStyle = Setting.MarkerColor;
        context.font = Setting.CanvasTextFont;
        context.fillText(label, Setting.MarkerPadding, markerY + Setting.MarkerPadding);
    }

    public click = (activity: Activity): void => {
        this.data = this.data || activity;
        this.drawnView = this.view();
        let heat = this.transform();
        let canvas = this.overlay();
        let ctx = canvas.getContext(Constant.Context);

        if (canvas.width > 0 && canvas.height > 0) {
            // To speed up canvas rendering, we draw ring & gradient on an offscreen canvas, so we can use drawImage API
            // Canvas performance tips: https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas
            // Pre-render similar primitives or repeating objects on an offscreen canvas
            let ring = this.getRing();
            let gradient = this.getGradient();
            // Convertlyft (CVL-388): the page's on-screen scale, read off the frame the player shrinks to fit.
            let frame = this.state.window.frameElement as HTMLElement;
            let k = frame ? frame.getBoundingClientRect().width / canvas.width : 1;
            if (!(k > 0)) { k = 1; }

            // Render activity for each (x,y) coordinate in our data
            for (let entry of heat) {
                let r = Setting.Radius * dotScale(entry.a, k);
                ctx.globalAlpha = entry.a;
                ctx.drawImage(ring, entry.x - r, entry.y - r, r * 2, r * 2);
            }

            // Add color to the canvas based on alpha value of each pixel
            let pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
            for (let i = 0; i < pixels.data.length; i += 4) {
                // For each pixel, we have 4 entries in data array: (r,g,b,a)
                // To pick the right color from gradient pixels, we look at the alpha value of the pixel
                // Alpha value ranges from 0-255
                let alpha = pixels.data[i+3];
                if (alpha > 0) {
                    let offset = (alpha - 1) * 4;
                    pixels.data[i] = gradient.data[offset];
                    pixels.data[i + 1] = gradient.data[offset + 1];
                    pixels.data[i + 2] = gradient.data[offset + 2];
                    // Convertlyft (CVL-388): twice as opaque, so a quiet spot still shows over the page
                    pixels.data[i + 3] = Math.min(255, alpha * 2);
                }
            }
            ctx.putImageData(pixels, 0, 0);

            // Convertlyft (CVL-388): a dark ring round each dot, so it stands out on a white page too
            ctx.globalAlpha = 1;
            ctx.strokeStyle = "rgba(0,0,0,0.6)";
            ctx.lineWidth = Math.max(1, 1.5 / k);
            for (let entry of heat) {
                ctx.beginPath();
                ctx.arc(entry.x, entry.y, Setting.Radius * 0.6 * dotScale(entry.a, k), 0, Math.PI * 2);
                ctx.stroke();
            }
        };
        this.show(canvas);
    }

    private overlay = (): HTMLCanvasElement => {
        // Create canvas for visualizing heatmap
        let doc = this.state.window.document;
        let win = this.state.window;
        let de = doc.documentElement;
        let canvas = doc.getElementById(Constant.HeatmapCanvas) as HTMLCanvasElement;
        if (canvas === null) {
            canvas = doc.createElement(Constant.Canvas) as HTMLCanvasElement;
            canvas.id = Constant.HeatmapCanvas;
            canvas.width = 0;
            canvas.height = 0;
            canvas.style.position = Constant.Absolute;
            canvas.style.zIndex = `${Setting.ZIndex}`;
            de.appendChild(canvas);
            win.addEventListener("scroll", this.redraw, { passive: true, capture: true });
            win.addEventListener("resize", this.redraw, { passive: true, capture: true });
            this.observer = this.state.window["ResizeObserver"] ? new ResizeObserver(this.redraw) : null;

            if (this.observer) { this.observer.observe(doc.body); }
        }

        // Ensure canvas is positioned correctly
        canvas.width = Math.min(de.clientWidth, CanvasMaxSide);
        canvas.height = Math.min(de.clientHeight, CanvasMaxSide);
        canvas.style.left = win.pageXOffset + Constant.Pixel;
        canvas.style.top = win.pageYOffset + Constant.Pixel;
        canvas.getContext(Constant.Context).clearRect(0, 0, canvas.width, canvas.height);

        return canvas;
    }

    // Convertlyft (CVL-473): the stage frame is sandboxed with no allow-scripts, and a <canvas> in a document that runs
    // no script shows its fallback, never its bitmap (it lays out 0x0). So after every draw (the first and each redraw
    // on scroll or resize) the bitmap is copied into an <img> at the canvas's place; pointer-events none keeps the
    // page's own hover (the scroll map's readout) working under it.
    private show = (canvas: HTMLCanvasElement): void => {
        let doc = this.state.window.document;
        let img = doc.getElementById(HeatmapImage) as HTMLImageElement;
        if (img === null) {
            img = doc.createElement("img") as HTMLImageElement;
            img.id = HeatmapImage;
            img.alt = "";
            doc.documentElement.appendChild(img);
        }
        canvas.style.visibility = "hidden";
        let drawn = canvas.width > 0 && canvas.height > 0;
        if (drawn) { img.src = canvas.toDataURL(); } else { img.removeAttribute("src"); }
        // !important: the recorded page's own img rules (max-width: 100%, height: auto, ...) must not resize it.
        img.style.cssText = [
            `display: ${drawn ? "block" : "none"}`, `position: ${Constant.Absolute}`, `z-index: ${Setting.ZIndex}`,
            `left: ${canvas.style.left}`, `top: ${canvas.style.top}`,
            `width: ${canvas.width}${Constant.Pixel}`, `height: ${canvas.height}${Constant.Pixel}`,
            "max-width: none", "max-height: none", "min-width: 0", "min-height: 0", "margin: 0", "padding: 0", "border: 0",
            "opacity: 1", "transform: none", "filter: none", "visibility: visible", "pointer-events: none",
        ].map((d) => `${d} !important`).join("; ");
    }

    private getRing = (): HTMLCanvasElement => {
        if (this.offscreenRing === null) {
            let doc = this.state.window.document;
            this.offscreenRing = doc.createElement(Constant.Canvas) as HTMLCanvasElement;
            this.offscreenRing.width = Setting.Radius * 2;
            this.offscreenRing.height = Setting.Radius * 2;
            let ctx = this.offscreenRing.getContext(Constant.Context);
            ctx.shadowOffsetX = Setting.Radius * 2;
            ctx.shadowBlur = Setting.Radius / 2;
            ctx.shadowColor = Constant.Black;
            ctx.beginPath();
            ctx.arc(-Setting.Radius, Setting.Radius, Setting.Radius / 2, 0, Math.PI * 2, true);
            ctx.closePath();
            ctx.fill();
        }
        return this.offscreenRing;
    }

    private getGradient = (): ImageData => {
        if (this.gradientPixels === null) {
            let doc = this.state.window.document;
            let offscreenGradient = doc.createElement(Constant.Canvas) as HTMLCanvasElement;
            offscreenGradient.width = 1;
            offscreenGradient.height = Setting.Colors;
            let ctx = offscreenGradient.getContext(Constant.Context);
            let gradient = ctx.createLinearGradient(0, 0, 0, Setting.Colors);
            let step = 1 / HeatmapHelper.COLORS.length;
            for (let i = 0; i < HeatmapHelper.COLORS.length; i++) {
                gradient.addColorStop(step * (i + 1), HeatmapHelper.COLORS[i]);
            }
            ctx.fillStyle = gradient;
            ctx.fillRect(0, 0, 1, Setting.Colors);
            this.gradientPixels = ctx.getImageData(0, 0, 1, Setting.Colors);
        }
        return this.gradientPixels;
    }

    // Convertlyft (CVL-517): where the view is and how big; the dots only move when one of these does.
    private view = (): string => {
        let win = this.state.window;
        let doc = win && win.document;
        if (!doc) { return null; }
        let de = doc.documentElement;
        return [win.pageXOffset, win.pageYOffset, de.clientWidth, de.clientHeight, doc.body ? doc.body.scrollHeight : 0].join(Constant.Separator);
    }

    private redraw = (event): void => {
        if (this.data) {
            // Convertlyft (CVL-517): drawn once the view settles, and only when it moved or changed size, or a box inside
            // the page scrolled (body overflow hidden, a carousel): its content moved with the window still.
            let doc = this.state.window.document;
            let target = event && event.type === "scroll" ? event.target : null;
            if (target && target.nodeType === 1 && target !== doc.documentElement && target !== doc.body) { this.innerScroll = true; }
            if (this.timeout) { clearTimeout(this.timeout); }
            this.timeout = setTimeout(() => {
                this.timeout = null;
                let inner = this.innerScroll;
                this.innerScroll = false;
                if (this.data && (inner || this.view() !== this.drawnView)) { this.click(this.data); }
            }, RedrawSettle);
        }
        else if (this.scrollData) {
            if (event.type != 'scroll') {
                if (this.timeout) { clearTimeout(this.timeout); }
                this.timeout = setTimeout(this.scroll, Setting.Interval);
            }
        }
    }

    private transform = (): Heatmap[] => {
        let output: Heatmap[] = [];
        let points: { [key: string]: number } = {};
        let localMax = 0;
        let height = this.state.window && this.state.window.document ? this.state.window.document.documentElement.clientHeight : 0;
        for (let element of this.data) {
            // Modified by Convertlyft (CVL-473): fall back to the key's alpha hash when the beta one finds nothing.
            let el = (this.layout.get(element.hash) || (element.alpha ? this.layout.get(element.alpha) : null)) as HTMLElement;
            if (el && typeof el.getBoundingClientRect === "function") {
                let r = el.getBoundingClientRect();
                let v = this.visible(el, r, height);
                // Process clicks for only visible elements
                if (this.max === null || v) {
                    for(let i = 0; i < element.points; i++) {
                        let x = Math.round(r.left + (element.x[i] / Data.Setting.ClickPrecision) * r.width);
                        let y = Math.round(r.top + (element.y[i] / Data.Setting.ClickPrecision) * r.height);
                        let k = `${x}${Constant.Separator}${y}${Constant.Separator}${v ? 1 : 0}`;
                        points[k] = k in points ? points[k] + element.clicks[i] : element.clicks[i];
                        localMax = Math.max(points[k], localMax);
                    }
                }
            }
        }

        // Set the max value from the firs t
        this.max = this.max ? this.max : localMax;

        // Once all points are accounted for, convert everything into absolute (x, y)
        for (let coordinates of Object.keys(points)) {
            let parts = coordinates.split(Constant.Separator);
            let alpha = Math.min((points[coordinates] / this.max) + Setting.AlphaBoost, 1);
            if (parts[2] === "1") { output.push({ x: parseInt(parts[0], 10), y: parseInt(parts[1], 10), a: alpha }); }
        }

        return output;
    }

    private visible = (el: HTMLElement, r: DOMRect, height: number): boolean => {
        let doc: Document | ShadowRoot = this.state.window.document;
        let visibility = r.height > height ? true : false;
        if (visibility === false && r.width > 0 && r.height > 0) {
            while (!visibility && doc)
            {
                let shadowElement = null;
                let elements = doc.elementsFromPoint(r.left + (r.width / 2), r.top + (r.height / 2));
                for (let e of elements) {
                    // Ignore if top element ends up being the canvas element we added for heatmap visualization
                    if (e.tagName === Constant.Canvas || (e.id && e.id.indexOf(Constant.ClarityPrefix) === 0)) { continue; }
                    visibility = e === el;
                    shadowElement = e.shadowRoot && e.shadowRoot != doc ? e.shadowRoot : null;
                    break;
                }
                doc = shadowElement;
            }
        }
        return visibility && r.bottom >= 0 && r.top <= height;
    }
}
