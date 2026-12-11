"use strict";

/* eslint-disable @typescript-eslint/no-require-imports */

// The renderer runs the app's own web client against the local server; it needs
// no extra privileged bridge today. Kept so the window has a stable preload and
// future desktop-only hooks (e.g. native menus) have a place to live.
//
// The one thing it does hand over is the API token: the local server requires
// it on every /api request, and the token must never be readable over HTTP
// (anything that can reach the port could fetch the page and read it there).
// The main process puts it in the environment for both the server child and
// this preload; the renderer reads `window.flyingFreeDesktop.token`.
const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("flyingFreeDesktop", {
  isDesktop: true,
  platform: process.platform,
  token: process.env.FLYING_FREE_TOKEN || "",
});
