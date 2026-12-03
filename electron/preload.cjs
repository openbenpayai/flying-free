"use strict";

/* eslint-disable @typescript-eslint/no-require-imports */

// The renderer runs the app's own web client against the local server; it needs
// no extra privileged bridge today. Kept so the window has a stable preload and
// future desktop-only hooks (e.g. native menus) have a place to live.
const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("flyingFreeDesktop", {
  isDesktop: true,
  platform: process.platform,
});
