// Video as a picture. The plane, the site lens and every reveal are the same
// ones photographs use; this file only sets the element up safely.
//
//   pictures.video(stage?, videoElement, options)             a <video> already in the page
//   pictures.video(stage?, posterImage, { src: 'clip.mp4' })  the film is made in script when the poster nears the window
//   <video data-stage="video" src="clip.mp4" poster="clip.jpg"></video>
//   <img data-stage="video" data-video="clip.mp4" src="clip.jpg" alt="...">
//
// Always muted, inline and looping. If the browser refuses to start it, the
// first touch, click or key press starts it. It plays only while its plane is
// on screen. Under reduced motion it holds its first frame (or the poster).
// With no WebGL the page shows the element itself.

import { VideoTexture, SRGBColorSpace, LinearFilter, ClampToEdgeWrapping } from '../lib/three.module.min.js';
import { Picture } from './plane.js';
import { args, element } from './shared.js';

const waiting = new Set();
let armed = false;
/** Start every refused video on the first gesture. */
function onGesture(video) {
  waiting.add(video);
  if (armed) return;
  armed = true;
  const go = () => {
    for (const v of waiting) v.play().catch(() => {});
    waiting.clear();
    armed = false;
    for (const type of ['pointerdown', 'touchstart', 'keydown']) window.removeEventListener(type, go, true);
  };
  for (const type of ['pointerdown', 'touchstart', 'keydown']) window.addEventListener(type, go, { capture: true, passive: true });
}

/** Muted, inline, looping: the settings every browser accepts for a film that starts by itself. */
export function prepareVideo(video, options = {}) {
  video.muted = true;
  video.defaultMuted = true;
  video.loop = options.loop !== false;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('muted', '');
  if (options.crossOrigin !== false && !video.crossOrigin) video.crossOrigin = 'anonymous';
  if (!video.preload || video.preload === 'none') video.preload = 'metadata';
  return video;
}

/** Play, and if the browser says no, wait for the first gesture. */
export function playVideo(video) {
  const p = video.play();
  // Only a refusal waits for a gesture. A play() cut short by pause() (scrolled past while loading) is simply tried again later.
  if (p && p.catch) p.catch((e) => { if (e && e.name === 'NotAllowedError') onGesture(video); });
  return video;
}

/**
 * pictures.video(stage?, element, options)
 *   src        the film, when `element` is a poster image or the <video> has none (or data-video)
 *   autoplay   true    play while on screen (never under reduced motion)
 *   loop       true
 *   plus everything a plane takes (lens, reveal, hero, travel, bloom ...).
 * Returns the picture, with .video (the element, once it exists), play() and pause().
 */
export function video(a, b, c) {
  const [stage, target, o] = args(a, b, c);
  const el = element(target);
  const isVideo = el.tagName === 'VIDEO';
  const src = o.src || el.dataset.video || '';
  const reduced = stage.quality.reduced;
  const auto = o.autoplay !== false && !reduced;
  const state = { video: isVideo ? el : null, texture: null, wanted: auto, swapped: false };

  if (isVideo) {
    prepareVideo(el, o);
    if (src && !el.currentSrc && !el.src) el.src = src;
    el.preload = 'auto';                       // the plane needs a first frame to show
    if (auto) playVideo(el);
  }

  const make = (p) => {
    // The film is created only when its poster is about to be seen.
    const v = prepareVideo(document.createElement('video'), o);
    v.preload = 'auto';
    v.src = src;
    state.video = v;
    p.video = v;
    v.addEventListener('loadeddata', () => {
      if (state.disposed) return;
      const t = new VideoTexture(v);
      t.colorSpace = SRGBColorSpace;
      t.minFilter = t.magFilter = LinearFilter;
      t.wrapS = t.wrapT = ClampToEdgeWrapping;
      t.needsUpdate = true;
      // Keep the poster until a frame of the film has been uploaded, then swap.
      const old = p.item.texture;
      p.item.texture = t;
      p.uniforms.uMap.value = t;
      p.item.mediaSize.set(v.videoWidth || 16, v.videoHeight || 9);
      state.texture = t;
      state.swapped = true;
      if (old) old.dispose();
      stage.mirror.measureItem(p.item);
      p.refit(false);
    }, { once: true });
    if (state.wanted) playVideo(v);
  };

  const picture = new Picture(stage, el, o, {
    kind: 'video',
    tick(p, frame, top) {
      const h = p.item.rect.height;
      const near = top < frame.height * 1.5 && top + h > -frame.height * 0.5;
      const on = top < frame.height && top + h > 0;
      if (!state.video && src && near) make(p);
      const v = state.video;
      if (!v) return false;
      if (isVideo && !state.first && v.readyState >= 2 && p.item.texture) { state.first = true; p.item.texture.needsUpdate = true; }
      // Play only while it can be seen.
      if (state.wanted && on && v.paused && v.readyState >= 2 && !waiting.has(v)) playVideo(v);
      else if (!on && !v.paused) v.pause();
      p.ambient = !v.paused && !v.ended;
      // A film someone has unmuted is being watched: it shows clean.
      if (p.lensOn && !v.muted && !v.paused && p.lensTween.to !== 1) p.clear(true);
      return false;
    },
    dispose() {
      state.disposed = true;
      const v = state.video;
      if (v) { waiting.delete(v); v.pause(); if (!isVideo) { v.removeAttribute('src'); v.load(); } }
    },
  });
  picture.video = state.video;
  picture.play = () => { state.wanted = true; if (state.video) playVideo(state.video); return picture; };
  picture.pause = () => { state.wanted = false; if (state.video) state.video.pause(); picture.ambient = false; return picture; };
  return picture;
}
