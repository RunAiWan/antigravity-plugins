'use strict';

// Windows silent subprocess preload for background Node scripts (e.g. create-mr-batch.js).
// On Windows, `windowsHide: true` does not propagate to grandchild processes spawned by the script.
// Preloading this via `node -r win_hide_preload.cjs` ensures child_process calls default to `windowsHide: true`.
(function initWinHidePreload() {
  if (process.platform !== 'win32' && process.env.GB_WIN_HIDE_FORCE !== '1') return;
  if (global.__gbWinHidePreloadInstalled) return;
  global.__gbWinHidePreloadInstalled = true;

  const cp = require('node:child_process');
  const util = require('node:util');
  const Module = require('node:module');

  const customPromisify = util.promisify && util.promisify.custom;

  function withWinHide(opts) {
    if (!opts || typeof opts !== 'object') return { windowsHide: true };
    if (opts.windowsHide !== undefined) return opts;
    return { ...opts, windowsHide: true };
  }

  function normalizeSpawnLikeArgs(args) {
    if (args.length <= 1) {
      return [args[0], { windowsHide: true }];
    }
    if (Array.isArray(args[1])) {
      return [args[0], args[1], withWinHide(args[2]), ...args.slice(3)];
    }
    if (args[1] && typeof args[1] === 'object') {
      return [args[0], withWinHide(args[1]), ...args.slice(2)];
    }
    return [args[0], args[1], withWinHide(args[2]), ...args.slice(3)];
  }

  function normalizeExecArgs(args) {
    if (typeof args[1] === 'function') {
      return [args[0], { windowsHide: true }, ...args.slice(1)];
    }
    return [args[0], withWinHide(args[1]), ...args.slice(2)];
  }

  function normalizeExecFileArgs(args) {
    if (args.length <= 1) {
      return [args[0], { windowsHide: true }];
    }
    if (Array.isArray(args[1])) {
      if (typeof args[2] === 'function') {
        return [args[0], args[1], { windowsHide: true }, ...args.slice(2)];
      }
      return [args[0], args[1], withWinHide(args[2]), ...args.slice(3)];
    }
    if (typeof args[1] === 'function') {
      return [args[0], { windowsHide: true }, ...args.slice(1)];
    }
    if (args[1] && typeof args[1] === 'object') {
      return [args[0], withWinHide(args[1]), ...args.slice(2)];
    }
    if (typeof args[2] === 'function') {
      return [args[0], [], { windowsHide: true }, ...args.slice(2)];
    }
    return [args[0], [], withWinHide(args[2]), ...args.slice(3)];
  }

  for (const name of ['spawn', 'spawnSync', 'execFileSync', 'fork']) {
    const orig = cp[name];
    if (typeof orig !== 'function') continue;
    cp[name] = function wrappedSpawnLike(...args) {
      return orig.apply(this, normalizeSpawnLikeArgs(args));
    };
  }

  if (typeof cp.execSync === 'function') {
    const origExecSync = cp.execSync;
    cp.execSync = function wrappedExecSync(command, options, ...rest) {
      return origExecSync.call(this, command, withWinHide(options), ...rest);
    };
  }

  if (typeof cp.exec === 'function') {
    const origExec = cp.exec;
    const wrappedExec = function wrappedExec(...args) {
      return origExec.apply(this, normalizeExecArgs(args));
    };
    if (customPromisify && typeof origExec[customPromisify] === 'function') {
      const origCustom = origExec[customPromisify];
      Object.defineProperty(wrappedExec, customPromisify, {
        value: function wrappedExecAsync(command, options, ...rest) {
          return origCustom.call(this, command, withWinHide(options), ...rest);
        },
        enumerable: false,
      });
    }
    cp.exec = wrappedExec;
  }

  if (typeof cp.execFile === 'function') {
    const origExecFile = cp.execFile;
    const wrappedExecFile = function wrappedExecFile(...args) {
      return origExecFile.apply(this, normalizeExecFileArgs(args));
    };
    if (customPromisify && typeof origExecFile[customPromisify] === 'function') {
      const origCustom = origExecFile[customPromisify];
      Object.defineProperty(wrappedExecFile, customPromisify, {
        value: function wrappedExecFileAsync(...args) {
          return origCustom.apply(this, normalizeSpawnLikeArgs(args));
        },
        enumerable: false,
      });
    }
    cp.execFile = wrappedExecFile;
  }

  try {
    if (typeof Module.syncBuiltinESMExports === 'function') {
      Module.syncBuiltinESMExports();
    }
  } catch {}
})();
