import { grant } from "@voyd-lang/js-host";
import {
  CanvasDraw,
  CanvasMeasure,
  type CanvasDrawHandlers,
} from "../browser.generated.js";
import { attempt, browserWindow, resolveElement, status } from "./platform.js";
import { paintedSize } from "../canvas-size.js";

type Drawing = Parameters<CanvasDrawHandlers["paint"]>[1];
type Draw = Drawing["commands"][number];

/** Execute into a disposable surface. Invalid commands, styles and stack
 * underflow must leave the previous drawing and its dimensions untouched. */
export function canvasDrawGrant(container: Element) {
  const win = browserWindow(container);
  const document = container.ownerDocument;
  return grant.capability(CanvasDraw, {
    paint: (target, frame) =>
      status(() => {
        const node = resolveElement(container, target.id);
        if (!(node instanceof win.HTMLCanvasElement))
          throw new TypeError("Expected a canvas target");
        const ratio = Math.max(1, win.devicePixelRatio || 1);
        const width = Math.ceil(frame.width * ratio);
        const height = Math.ceil(frame.height * ratio);
        if (
          frame.version !== 1 ||
          width < 1 ||
          height < 1 ||
          width > 16384 ||
          height > 16384 ||
          width * height > 16_777_216 ||
          frame.commands.length > 100_000
        )
          throw new RangeError("Invalid VX canvas frame");
        const buffer = document.createElement("canvas");
        buffer.width = width;
        buffer.height = height;
        const ctx = context(buffer);
        ctx.scale(ratio, ratio);
        paint(ctx, frame.commands, ratio);
        const output = context(node);
        node.width = width;
        node.height = height;
        node.style.width = frame.width + "px";
        node.style.height = frame.height + "px";
        output.drawImage(buffer, 0, 0);
        paintedSize.set(node, { width: frame.width, height: frame.height });
      }),
  });
}

export function canvasMeasureGrant(document: Document) {
  return grant.capability(CanvasMeasure, {
    measure: (font, text) =>
      attempt(() => {
        const ctx = context(document.createElement("canvas"));
        setFont(ctx, font);
        const metrics = ctx.measureText(text);
        return {
          width: metrics.width,
          ascent: metrics.actualBoundingBoxAscent,
          descent: metrics.actualBoundingBoxDescent,
        };
      }),
  });
}

function context(canvas: HTMLCanvasElement) {
  const result = canvas.getContext("2d");
  if (!result) throw new Error("2D canvas unavailable");
  return result;
}

function setFont(ctx: CanvasRenderingContext2D, value: string) {
  // The Canvas API silently ignores invalid assignments. Use two distinct
  // sentinels to distinguish rejection from normalization of a valid value.
  ctx.font = "10px sans-serif";
  ctx.font = value;
  if (ctx.font !== "10px sans-serif") return;
  ctx.font = "11px serif";
  ctx.font = value;
  if (ctx.font === "11px serif") throw new TypeError("Invalid canvas font");
}

function color(
  ctx: CanvasRenderingContext2D,
  name: "fillStyle" | "strokeStyle",
  value: string,
) {
  ctx[name] = "#000000";
  ctx[name] = value;
  if (ctx[name] !== "#000000") return;
  ctx[name] = "#ffffff";
  ctx[name] = value;
  if (ctx[name] === "#ffffff") throw new TypeError("Invalid canvas color");
}

function paint(
  ctx: CanvasRenderingContext2D,
  commands: readonly Draw[],
  ratio: number,
) {
  let depth = 0;
  for (const op of commands) {
    for (const number of Object.values(op))
      if (typeof number === "number" && !Number.isFinite(number))
        throw new RangeError("Non-finite canvas argument");
    switch (op.$variant) {
      case "Save":
        if (++depth > 256) throw new RangeError("Canvas state stack overflow");
        ctx.save();
        break;
      case "Restore":
        if (--depth < 0) throw new RangeError("Canvas state stack underflow");
        ctx.restore();
        break;
      case "Begin":
        ctx.beginPath();
        break;
      case "Close":
        ctx.closePath();
        break;
      case "Move":
        ctx.moveTo(op.x, op.y);
        break;
      case "Line":
        ctx.lineTo(op.x, op.y);
        break;
      case "Arc":
        ctx.arc(op.x, op.y, op.radius, op.start, op.end, op.anticlockwise);
        break;
      case "ArcTo":
        ctx.arcTo(op.x1, op.y1, op.x2, op.y2, op.radius);
        break;
      case "Ellipse":
        ctx.ellipse(
          op.x,
          op.y,
          op.radius_x,
          op.radius_y,
          op.rotation,
          op.start,
          op.end,
          op.anticlockwise,
        );
        break;
      case "Curve":
        ctx.bezierCurveTo(op.x1, op.y1, op.x2, op.y2, op.x, op.y);
        break;
      case "Quadratic":
        ctx.quadraticCurveTo(op.x1, op.y1, op.x, op.y);
        break;
      case "Rect":
        ctx.rect(op.x, op.y, op.width, op.height);
        break;
      case "Fill":
        ctx.fill();
        break;
      case "Stroke":
        ctx.stroke();
        break;
      case "Clip":
        ctx.clip();
        break;
      case "FillRect":
        ctx.fillRect(op.x, op.y, op.width, op.height);
        break;
      case "StrokeRect":
        ctx.strokeRect(op.x, op.y, op.width, op.height);
        break;
      case "Clear":
        ctx.clearRect(op.x, op.y, op.width, op.height);
        break;
      case "FillStyle":
        color(ctx, "fillStyle", op.color);
        break;
      case "StrokeStyle":
        color(ctx, "strokeStyle", op.color);
        break;
      case "LineWidth":
        if (op.width <= 0) throw new RangeError("Invalid canvas line width");
        ctx.lineWidth = op.width;
        break;
      case "LineCap":
        ctx.lineCap = op.cap as CanvasLineCap;
        if (ctx.lineCap !== op.cap)
          throw new TypeError("Invalid canvas line cap");
        break;
      case "LineJoin":
        ctx.lineJoin = op.join as CanvasLineJoin;
        if (ctx.lineJoin !== op.join)
          throw new TypeError("Invalid canvas line join");
        break;
      case "Dash":
        if (op.segments.some((x) => !Number.isFinite(x) || x < 0))
          throw new TypeError("Invalid canvas dash");
        ctx.setLineDash([...op.segments]);
        break;
      case "Alpha":
        if (op.value < 0 || op.value > 1)
          throw new RangeError("Invalid canvas alpha");
        ctx.globalAlpha = op.value;
        break;
      case "Composite":
        ctx.globalCompositeOperation = op.mode as GlobalCompositeOperation;
        if (ctx.globalCompositeOperation !== op.mode)
          throw new TypeError("Invalid canvas compositing mode");
        break;
      case "Translate":
        ctx.translate(op.x, op.y);
        break;
      case "Rotate":
        ctx.rotate(op.radians);
        break;
      case "Scale":
        ctx.scale(op.x, op.y);
        break;
      case "Transform":
        ctx.transform(op.a, op.b, op.c, op.d, op.e, op.f);
        break;
      case "ResetTransform":
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        break;
      case "Font":
        setFont(ctx, op.font);
        break;
      case "Align":
        ctx.textAlign = op.align as CanvasTextAlign;
        ctx.textBaseline = op.baseline as CanvasTextBaseline;
        if (ctx.textAlign !== op.align || ctx.textBaseline !== op.baseline)
          throw new TypeError("Invalid canvas text alignment");
        break;
      case "Text":
        ctx.fillText(op.text, op.x, op.y);
        break;
      case "StrokeText":
        ctx.strokeText(op.text, op.x, op.y);
        break;
      default:
        throw new TypeError("Unknown VX draw operation");
    }
  }
  if (depth) throw new RangeError("Unbalanced canvas state");
}
