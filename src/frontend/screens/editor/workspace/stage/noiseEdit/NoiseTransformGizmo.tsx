/**
 * Pure SVG manipulation gizmo and floating status chip for stage noise editing.
 *
 * Renders the projected noise-area outline, eight rotated resize handles, top
 * rotation stem and handle, centre crosshair, optional axis snap guides, and
 * the compact status/metrics chip. Pointer capture and draft mutations stay in
 * `NoiseTransformOverlay.tsx`.
 */
import type { PointerEvent as ReactPointerEvent } from "react";
import type { NoiseAreaSample } from "../../../../../../core/global/chart/noise/noiseRuntime.ts";
import type { BlockAreaPoint } from "../../../../../../core/global/chart/noise/blockArea.ts";
import {
  computeNoiseTransformHandlePoints,
  noiseTransformPoseDisplaySize,
  type NoiseTransformHandle,
  type NoiseTransformPose,
} from "../../../../../../core/edit/noise/noiseTransformMath.ts";
import { useTranslation } from "../../../../../../i18n/react.ts";
import {
  cursorForNoiseResizeHandle,
  formatNoiseMetric,
  NOISE_CORNER_HANDLE_SET,
  NOISE_RESIZE_HANDLES,
  noiseChartToScreen,
  type NoiseStageFrame,
} from "./noiseStageGeometry.ts";

const ROTATE_STEM_SCREEN_PX = 32;

/** Props for {@link NoiseTransformGizmo}. */
export interface NoiseTransformGizmoProps {
  readonly frame: NoiseStageFrame;
  readonly pose: NoiseTransformPose;
  readonly corners: readonly BlockAreaPoint[];
  readonly areaState: NoiseAreaSample["state"];
  readonly areaInvert: boolean;
  readonly activeHandle: NoiseTransformHandle | null;
  readonly showSnapGuides: boolean;
  readonly onStartHandleGesture: (
    event: ReactPointerEvent<SVGElement>,
    handle: NoiseTransformHandle,
  ) => void;
}

/** Projects and paints the stage transform gizmo and status chip for one area. */
export function NoiseTransformGizmo({
  frame,
  pose,
  corners,
  areaState,
  areaInvert,
  activeHandle,
  showSnapGuides,
  onStartHandleGesture,
}: NoiseTransformGizmoProps) {
  const { t } = useTranslation();

  if (corners.length !== 4) {
    return null;
  }

  const screenCorners = corners.map((point) => noiseChartToScreen(point, frame));
  const rotateDistanceChart = frame.scaleY > 0 ? ROTATE_STEM_SCREEN_PX / frame.scaleY : 42;
  const handleWorldPoints = computeNoiseTransformHandlePoints(
    pose,
    frame.rotationAspect,
    rotateDistanceChart,
  );
  const handleScreenPoints = Object.fromEntries(
    (Object.keys(handleWorldPoints) as NoiseTransformHandle[]).map((key) => [
      key,
      noiseChartToScreen(handleWorldPoints[key], frame),
    ]),
  ) as Record<NoiseTransformHandle, BlockAreaPoint>;

  const displayMetrics = noiseTransformPoseDisplaySize(pose);
  const snapCenterX = showSnapGuides && Math.abs(displayMetrics.centerX) < 0.5;
  const snapCenterY = showSnapGuides && Math.abs(displayMetrics.centerY) < 0.5;

  const minY = Math.min(...screenCorners.map((point) => point.y), handleScreenPoints.rotate.y);
  const chipLeft = Math.max(108, Math.min(frame.stageWidth - 108, handleScreenPoints.move.x));
  const chipTop = Math.max(76, Math.min(frame.stageHeight - 86, minY - 14));

  const stateLabelKey =
    areaState === "active"
      ? "editorPanels.noiseTransform.stateActive"
      : areaState === "ready"
        ? "editorPanels.noiseTransform.stateReady"
        : areaState === "hidden"
          ? "editorPanels.noiseTransform.stateHidden"
          : "editorPanels.noiseTransform.stateDisabled";

  const polygonPoints = screenCorners
    .map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(" ");

  return (
    <>
      <svg
        className="noise-transform-svg"
        width={frame.stageWidth}
        height={frame.stageHeight}
        aria-hidden="false"
      >
        {snapCenterX && (
          <line
            className="noise-transform-snap-guide"
            x1={frame.originX}
            y1={0}
            x2={frame.originX}
            y2={frame.stageHeight}
          />
        )}
        {snapCenterY && (
          <line
            className="noise-transform-snap-guide"
            x1={0}
            y1={frame.originY}
            x2={frame.stageWidth}
            y2={frame.originY}
          />
        )}

        <polygon
          className="noise-transform-body-hit"
          points={polygonPoints}
          aria-label={t("editorPanels.noiseTransform.handleMove")}
          onPointerDown={(event) => onStartHandleGesture(event, "move")}
        />

        <polygon className="noise-transform-outline-halo" points={polygonPoints} />
        <polygon
          className="noise-transform-outline"
          points={polygonPoints}
          data-invert={areaInvert ? "true" : undefined}
          data-state={areaState}
        />

        <line
          className="noise-transform-rotate-stem"
          x1={handleScreenPoints.n.x}
          y1={handleScreenPoints.n.y}
          x2={handleScreenPoints.rotate.x}
          y2={handleScreenPoints.rotate.y}
        />

        <g className="noise-transform-center-cross" aria-hidden="true">
          <line
            x1={handleScreenPoints.move.x - 8}
            y1={handleScreenPoints.move.y}
            x2={handleScreenPoints.move.x + 8}
            y2={handleScreenPoints.move.y}
          />
          <line
            x1={handleScreenPoints.move.x}
            y1={handleScreenPoints.move.y - 8}
            x2={handleScreenPoints.move.x}
            y2={handleScreenPoints.move.y + 8}
          />
          <circle
            className="noise-transform-center-dot"
            cx={handleScreenPoints.move.x}
            cy={handleScreenPoints.move.y}
            r={3}
          />
        </g>

        <circle
          className="noise-transform-rotate-handle"
          cx={handleScreenPoints.rotate.x}
          cy={handleScreenPoints.rotate.y}
          r={6}
          data-active={activeHandle === "rotate" ? "true" : undefined}
          aria-label={t("editorPanels.noiseTransform.handleRotate")}
          onPointerDown={(event) => onStartHandleGesture(event, "rotate")}
        />

        {NOISE_RESIZE_HANDLES.map((handle) => {
          const point = handleScreenPoints[handle];
          const isCorner = NOISE_CORNER_HANDLE_SET.has(handle);
          const size = isCorner ? 10 : 8;
          const half = size / 2;
          const cursor = cursorForNoiseResizeHandle(handle, pose.rotation);
          return (
            <rect
              key={handle}
              className="noise-transform-handle"
              x={point.x - half}
              y={point.y - half}
              width={size}
              height={size}
              rx={isCorner ? 1.5 : 4}
              data-handle-kind={isCorner ? "corner" : "edge"}
              data-active={activeHandle === handle ? "true" : undefined}
              style={{ cursor }}
              aria-label={t("editorPanels.noiseTransform.handleResize")}
              onPointerDown={(event) => onStartHandleGesture(event, handle)}
            />
          );
        })}
      </svg>

      <div className="noise-transform-chip" style={{ left: `${chipLeft}px`, top: `${chipTop}px` }}>
        <span className="noise-transform-state-dot" data-state={areaState} aria-hidden="true" />
        <span className="noise-transform-state-text">{t(stateLabelKey)}</span>
        <span className="noise-transform-chip-metrics">
          {t("editorPanels.noiseTransform.chipPos", {
            x: formatNoiseMetric(displayMetrics.centerX),
            y: formatNoiseMetric(displayMetrics.centerY),
          })}
          {" · "}
          {t("editorPanels.noiseTransform.chipSize", {
            w: formatNoiseMetric(displayMetrics.width),
            h: formatNoiseMetric(displayMetrics.height),
          })}
          {" · "}
          {t("editorPanels.noiseTransform.chipRot", {
            deg: formatNoiseMetric(pose.rotation),
          })}
        </span>
      </div>
    </>
  );
}
