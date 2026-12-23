/**
 * 作品播放控制栏 + 分镜 / 分页导航（作品页底部）。
 *
 * 两种展示体验共用一条控制栏，但行为不同：
 * - 时间线（HTML 自动演示 / MP4 成片）：上一幕 / 播放暂停 / 下一幕、时间、进度拖动、倍速、循环、音量（成片）；
 * - 分页演示（pages）：上一页 / 下一页、页码 + 分页条；
 * - 自由交互（interactive）：只给「重置」；同时支持自动演示的页面显示 [自由交互] [自动演示] 切换。
 */
import type { JSX } from "react";
import {
  IconLoop,
  IconMute,
  IconNextScene,
  IconPause,
  IconPlay,
  IconPrevScene,
  IconVolume,
} from "../common/icons.tsx";
import { PLAYBACK_RATES, formatTime, type PlayerCapabilities, type PlayerScene } from "./player.ts";

export interface PlayerControlsProps {
  /** 当前画面来源：HTML 页面 / MP4 成片 */
  kind: "page" | "video";
  /** 页面是否声明了音频：有音频的 HTML 时间线也提供静音 / 音量控制 */
  hasAudio?: boolean;
  /** 展示模式：HTML 由协议决定；MP4 固定按时间线播放 */
  mode: "timeline" | "pages" | "interactive";
  capabilities: PlayerCapabilities;
  scenes: readonly PlayerScene[];
  durationMs: number;
  timeMs: number;
  /** 当前所在分镜 / 分页下标；不在任何一幕内为 -1 */
  activeScene: number;
  playing: boolean;
  rate: number;
  loop: boolean;
  muted: boolean;
  volume: number;
  scenesOpen: boolean;
  /** 同时支持交互与自动演示的页面：当前处于哪种模式 */
  htmlMode?: "demo" | "interactive";
  onTogglePlay: () => void;
  onSeek: (ms: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onSelectScene: (index: number) => void;
  onRate: (rate: number) => void;
  onToggleLoop: () => void;
  onToggleMute: () => void;
  onVolume: (volume: number) => void;
  onReset: () => void;
  onChangeHtmlMode?: (mode: "demo" | "interactive") => void;
  onToggleScenes: () => void;
}

const pad2 = (value: number): string => (value < 10 ? `0${value}` : String(value));

export const PlayerControls = ({
  kind,
  hasAudio = false,
  mode,
  capabilities,
  scenes,
  durationMs,
  timeMs,
  activeScene,
  playing,
  rate,
  loop,
  muted,
  volume,
  scenesOpen,
  htmlMode = "demo",
  onTogglePlay,
  onSeek,
  onPrev,
  onNext,
  onSelectScene,
  onRate,
  onToggleLoop,
  onToggleMute,
  onVolume,
  onReset,
  onChangeHtmlMode,
  onToggleScenes,
}: PlayerControlsProps): JSX.Element => {
  const pagesMode = mode === "pages";
  const mixed = kind === "page" && capabilities.interactive && capabilities.timeline;
  const interactiveOnly = (mode === "interactive" && !capabilities.timeline) || (mixed && htmlMode === "interactive");
  const timelineControls = !pagesMode && !interactiveOnly;
  const duration = Math.max(0, durationMs);
  const seekValue = Math.max(0, Math.min(Math.round(timeMs), Math.round(duration) || 0));
  const hasScenes = scenes.length > 0;
  const currentScene = activeScene >= 0 && activeScene < scenes.length ? scenes[activeScene] : undefined;
  const prevDisabled = pagesMode ? activeScene <= 0 : activeScene <= 0 || !hasScenes;
  const nextDisabled = pagesMode ? activeScene >= scenes.length - 1 : !hasScenes || activeScene >= scenes.length - 1;

  return (
    <div className="v-player-dock" id="playerDock">
      <div className="v-player" role="group" aria-label="播放控制">
        {mixed && onChangeHtmlMode ? (
          <div className="v-seg v-pmode" role="group" aria-label="预览方式">
            <button
              type="button"
              data-pmode="interactive"
              className={htmlMode === "interactive" ? "is-active" : undefined}
              aria-pressed={htmlMode === "interactive"}
              onClick={() => onChangeHtmlMode("interactive")}
            >
              自由交互
            </button>
            <button
              type="button"
              data-pmode="demo"
              className={htmlMode === "demo" ? "is-active" : undefined}
              aria-pressed={htmlMode === "demo"}
              onClick={() => onChangeHtmlMode("demo")}
            >
              自动演示
            </button>
          </div>
        ) : null}

        {interactiveOnly ? (
          <>
            <span className="v-player-tag">自由交互</span>
            {capabilities.reset ? (
              <button type="button" className="v-pbtn is-text" id="playerReset" onClick={onReset}>
                重置
              </button>
            ) : null}
            <span className="v-player-hint">可直接点击 / 拖动操作</span>
          </>
        ) : null}

        {pagesMode ? (
          <>
            <button
              type="button"
              className="v-pbtn"
              id="playerPrev"
              aria-label="上一页"
              title="上一页"
              disabled={prevDisabled}
              onClick={onPrev}
            >
              <IconPrevScene size={16} />
            </button>
            <span className="v-ptime" id="playerTime">
              第 {Math.max(0, activeScene) + 1} / {Math.max(1, scenes.length)} 页
            </span>
            <button
              type="button"
              className="v-pbtn"
              id="playerNext"
              aria-label="下一页"
              title="下一页"
              disabled={nextDisabled}
              onClick={onNext}
            >
              <IconNextScene size={16} />
            </button>
            {currentScene ? <span className="v-pscene-name">{currentScene.name}</span> : null}
            {capabilities.reset ? (
              <button type="button" className="v-pbtn is-text" id="playerReset" onClick={onReset}>
                重置
              </button>
            ) : null}
          </>
        ) : null}

        {timelineControls ? (
          <>
            <button
              type="button"
              className="v-pbtn"
              id="playerPrev"
              aria-label="上一幕"
              title="上一幕"
              disabled={prevDisabled}
              onClick={onPrev}
            >
              <IconPrevScene size={16} />
            </button>
            <button
              type="button"
              className="v-pbtn is-main"
              id="playerPlay"
              aria-label={playing ? "暂停" : "播放"}
              title={playing ? "暂停" : "播放"}
              onClick={onTogglePlay}
            >
              {playing ? <IconPause size={15} /> : <IconPlay size={15} />}
            </button>
            <button
              type="button"
              className="v-pbtn"
              id="playerNext"
              aria-label="下一幕"
              title="下一幕"
              disabled={nextDisabled}
              onClick={onNext}
            >
              <IconNextScene size={16} />
            </button>
            <span className="v-ptime" id="playerTime">
              {formatTime(timeMs)} <i>/</i> {formatTime(duration)}
            </span>
            <input
              type="range"
              className="v-pseek"
              id="playerSeek"
              aria-label="播放进度"
              min={0}
              max={Math.max(1, Math.round(duration))}
              step={50}
              value={seekValue}
              onChange={(event) => onSeek(Number(event.target.value))}
            />
            <select
              className="v-prate"
              id="playerRate"
              aria-label="播放速度"
              title="播放速度"
              value={String(rate)}
              onChange={(event) => onRate(Number(event.target.value) || 1)}
            >
              {PLAYBACK_RATES.map((value) => (
                <option key={value} value={String(value)}>
                  {value}x
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`v-pbtn${loop ? " is-active" : ""}`}
              id="playerLoop"
              aria-label="循环播放"
              aria-pressed={loop}
              title="循环播放"
              onClick={onToggleLoop}
            >
              <IconLoop size={15} />
            </button>
            {kind === "video" || hasAudio ? (
              <>
                <button
                  type="button"
                  className="v-pbtn"
                  id="playerMute"
                  aria-label={muted ? "取消静音" : "静音"}
                  aria-pressed={muted}
                  title={muted ? "取消静音" : "静音"}
                  onClick={onToggleMute}
                >
                  {muted ? <IconMute size={15} /> : <IconVolume size={15} />}
                </button>
                <input
                  type="range"
                  className="v-pvol"
                  id="playerVolume"
                  aria-label="音量"
                  min={0}
                  max={100}
                  value={muted ? 0 : volume}
                  onChange={(event) => onVolume(Number(event.target.value))}
                />
              </>
            ) : null}
            {mixed && capabilities.reset ? (
              <button type="button" className="v-pbtn is-text" id="playerReset" onClick={onReset}>
                重置
              </button>
            ) : null}
          </>
        ) : null}

        {hasScenes && !interactiveOnly ? (
          <button
            type="button"
            className={`v-pbtn is-text${scenesOpen ? " is-active" : ""}`}
            id="scenesToggle"
            aria-expanded={scenesOpen}
            aria-label={pagesMode ? "分页" : "分镜"}
            title={pagesMode ? "分页列表" : "分镜列表"}
            onClick={onToggleScenes}
          >
            {pagesMode ? "分页" : "分镜"} <span className="v-count">{scenes.length}</span>
          </button>
        ) : null}
      </div>

      {hasScenes && scenesOpen && !interactiveOnly ? (
        <div className="v-scenes" id="sceneStrip" aria-label={pagesMode ? "分页导航" : "分镜导航"}>
          {scenes.map((scene, index) => (
            <button
              type="button"
              key={`${scene.id}-${index}`}
              className={`v-scene${index === activeScene ? " is-active" : ""}`}
              data-scene-index={index}
              title={scene.name}
              onClick={() => onSelectScene(index)}
            >
              <span className="v-scene-idx">{pad2(index + 1)}</span>
              <span className="v-scene-name">{scene.name}</span>
              {!pagesMode ? <span className="v-scene-time">{formatTime(scene.startMs)}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};
