/**
 * The visual output: an expo-gl GLView running the same WebGL2 engine as web and desktop
 * (packages/visuals). The loop runs on the JS thread: feed audio -> analysis -> model -> render.
 */
import { useEffect, useRef } from "react";
import { GLView, type ExpoWebGLRenderingContext } from "expo-gl";
import { ModelRunner, keyHue, SIGNAL_INDEX, type AnimationModel } from "@tts/core";
import { VisualEngine } from "@tts/visuals";
import type { Background } from "../state/store";
import { audio } from "../audio/instance";

export interface StageStats {
  fps: number;
  frameMs: number;
}

export function Stage({ model, background, resolution, stats }: { model: AnimationModel; background: Background; resolution: [number, number]; stats: { current: StageStats } }) {
  const engineRef = useRef<VisualEngine | null>(null);
  const runnerRef = useRef(new ModelRunner(model));
  const rafRef = useRef(0);

  useEffect(() => {
    runnerRef.current.setModel(model);
  }, [model]);

  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    if (background.kind === "pattern") e.setPattern(background.pattern);
    else e.setTextureSource({ localUri: background.uri }, background.width, background.height);
  }, [background]);

  useEffect(() => {
    engineRef.current?.setResolution(resolution[0], resolution[1]);
  }, [resolution]);

  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current);
    engineRef.current?.dispose();
    engineRef.current = null;
  }, []);

  const onContextCreate = (gl: ExpoWebGLRenderingContext) => {
    const engine = new VisualEngine(gl as unknown as WebGL2RenderingContext, resolution[0], resolution[1]);
    engineRef.current = engine;
    if (background.kind === "pattern") engine.setPattern(background.pattern);
    else engine.setTextureSource({ localUri: background.uri }, background.width, background.height);
    let frames = 0;
    let workMs = 0;
    let windowStart = performance.now();
    const loop = (now: number) => {
      rafRef.current = requestAnimationFrame(loop);
      if (engineRef.current !== engine) return;
      const t0 = performance.now();
      audio.tick();
      const signals = audio.signals;
      const values = runnerRef.current.update(signals, audio.events, now);
      engine.render({ values, timeS: now / 1000, keyHue: keyHue(audio.key), bass: signals[SIGNAL_INDEX.bass_energy] });
      engine.present(gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.endFrameEXP();
      frames++;
      workMs += performance.now() - t0;
      if (now - windowStart >= 1000) {
        stats.current = { fps: (frames * 1000) / (now - windowStart), frameMs: workMs / frames };
        frames = 0;
        workMs = 0;
        windowStart = now;
      }
    };
    rafRef.current = requestAnimationFrame(loop);
  };

  return <GLView style={{ flex: 1 }} onContextCreate={onContextCreate} />;
}
