'use strict';

// Zero-intrusion Webpack 5 Worktree Junction/Symlink fix preload
// Activates ONLY when GB_WORKTREE_WEBPACK_FIX=1 AND current project's node_modules is a symlink/junction.
(function initWorktreeWebpackFix() {
  if (process.env.GB_WORKTREE_WEBPACK_FIX !== '1') return;
  if (global.__gbWorktreeWebpackFixInstalled) return;
  global.__gbWorktreeWebpackFixInstalled = true;

  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const crypto = require('node:crypto');
  const Module = require('node:module');

  function findSymlinkedWorktreeRoot(startDir) {
    let dir = path.resolve(startDir || process.cwd());
    for (let i = 0; i < 8; i += 1) {
      const nm = path.join(dir, 'node_modules');
      try {
        const st = fs.lstatSync(nm);
        if (st.isSymbolicLink()) return dir;
        if (st.isDirectory()) return '';
      } catch {}
      const parent = path.dirname(dir);
      if (!parent || parent === dir) break;
      dir = parent;
    }
    return '';
  }

  function getIsolatedCacheBase(wtRoot) {
    const norm = process.platform === 'win32' ? wtRoot.toLowerCase() : wtRoot;
    const hash = crypto.createHash('sha1').update(norm).digest('hex').slice(0, 10);
    const slug = (path.basename(wtRoot) || 'wt').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 32);
    return path.join(os.tmpdir(), 'gb-wt-cache', `${slug}-${hash}`);
  }

  const NODE_MODULES_CACHE_RE = /node_modules[\\/]\.cache(?:[\\/](.*))?$/i;
  const MANAGED_PATH_RE = /^(.+?[\\/]node_modules[\\/])/;

  function rewriteCachePath(val, cacheBase, fallbackSubdir) {
    if (val === true) {
      return path.join(cacheBase, fallbackSubdir);
    }
    if (typeof val === 'string') {
      const m = val.match(NODE_MODULES_CACHE_RE);
      if (m) {
        return m[1] ? path.join(cacheBase, m[1]) : path.join(cacheBase, fallbackSubdir);
      }
    }
    return val;
  }

  function patchLoaderEntry(entry, cacheBase) {
    if (!entry || typeof entry !== 'object') return;
    const loaderStr = typeof entry.loader === 'string' ? entry.loader : '';
    const isCacheableLoader = /(?:babel-loader|cache-loader|eslint-loader|ts-loader|thread-loader|vue-loader)/i.test(loaderStr);
    const opts = entry.options;
    if (opts && typeof opts === 'object') {
      if ('cacheDirectory' in opts) {
        const sub = /babel/i.test(loaderStr)
          ? 'babel-loader'
          : (/cache-loader/i.test(loaderStr) ? 'cache-loader' : 'loader-cache');
        opts.cacheDirectory = rewriteCachePath(opts.cacheDirectory, cacheBase, sub);
      } else if (isCacheableLoader && /cache-loader/i.test(loaderStr) && !opts.cacheDirectory) {
        opts.cacheDirectory = path.join(cacheBase, 'cache-loader');
      }
      if ('cacheLocation' in opts) {
        opts.cacheLocation = rewriteCachePath(opts.cacheLocation, cacheBase, 'eslint-cache');
      }
    }
  }

  function patchRules(rules, cacheBase) {
    if (!Array.isArray(rules)) return;
    for (const rule of rules) {
      if (!rule || typeof rule !== 'object') continue;
      patchLoaderEntry(rule, cacheBase);
      if (Array.isArray(rule.use)) {
        for (const u of rule.use) patchLoaderEntry(u, cacheBase);
      } else if (rule.use && typeof rule.use === 'object') {
        patchLoaderEntry(rule.use, cacheBase);
      }
      if (Array.isArray(rule.loaders)) {
        for (const u of rule.loaders) patchLoaderEntry(u, cacheBase);
      }
      if (Array.isArray(rule.oneOf)) patchRules(rule.oneOf, cacheBase);
      if (Array.isArray(rule.rules)) patchRules(rule.rules, cacheBase);
    }
  }

  function patchWatchIgnored(existing) {
    const extras = ['**/node_modules/**', '**/.git/**', '**/.worktrees/**'];
    if (!existing) return extras;
    if (typeof existing === 'string') {
      const list = [existing];
      for (const g of extras) {
        if (!list.includes(g)) list.push(g);
      }
      return list;
    }
    if (Array.isArray(existing)) {
      const list = existing.slice();
      for (const g of extras) {
        if (!list.includes(g)) list.push(g);
      }
      return list;
    }
    if (existing instanceof RegExp) {
      const src = existing.source || '';
      if (src.includes('.worktrees') && src.includes('.git')) return existing;
      try {
        return new RegExp(`(?:${src})|(?:[\\\\/](?:\\.git|\\.worktrees)[\\\\/])`, existing.flags);
      } catch {
        return existing;
      }
    }
    return existing;
  }

  function patchWebpackConfig(config, wtRoot) {
    if (!config) return config;
    if (Array.isArray(config)) {
      return config.map((item) => patchWebpackConfig(item, wtRoot));
    }
    if (typeof config === 'function') {
      return function patchedConfigFn(...args) {
        const res = config.apply(this, args);
        if (res && typeof res.then === 'function') {
          return res.then((resolved) => patchWebpackConfig(resolved, wtRoot));
        }
        return patchWebpackConfig(res, wtRoot);
      };
    }
    if (typeof config !== 'object') return config;

    try {
      const cacheBase = getIsolatedCacheBase(wtRoot);
      try { fs.mkdirSync(cacheBase, { recursive: true }); } catch {}

      // 1. Webpack 5 snapshot.managedPaths: recognize virtual symlink/junction node_modules paths
      if (!config.snapshot || typeof config.snapshot !== 'object') {
        config.snapshot = {};
      }
      const existingManaged = Array.isArray(config.snapshot.managedPaths)
        ? config.snapshot.managedPaths.slice()
        : [];
      const hasBroadRegex = existingManaged.some(
        (p) => p instanceof RegExp && p.source === MANAGED_PATH_RE.source
      );
      if (!hasBroadRegex) {
        existingManaged.unshift(MANAGED_PATH_RE);
      }
      config.snapshot.managedPaths = existingManaged;

      // 2. watchOptions.ignored: prevent Watchpack scanning .git / .worktrees / node_modules
      if (!config.watchOptions || typeof config.watchOptions !== 'object') {
        config.watchOptions = {};
      }
      config.watchOptions.ignored = patchWatchIgnored(config.watchOptions.ignored);

      // 3. Isolate loader caches (babel-loader, cache-loader, eslint-loader, etc.)
      if (config.module && Array.isArray(config.module.rules)) {
        patchRules(config.module.rules, cacheBase);
      }

      // 4. Isolate Webpack 5 filesystem cache
      if (config.cache && typeof config.cache === 'object' && config.cache.type === 'filesystem') {
        if (!config.cache.cacheDirectory) {
          config.cache.cacheDirectory = path.join(cacheBase, 'webpack');
        } else {
          config.cache.cacheDirectory = rewriteCachePath(config.cache.cacheDirectory, cacheBase, 'webpack');
        }
      }

      // 5. Isolate plugin caches pointing to node_modules/.cache
      const patchPluginList = (list) => {
        if (!Array.isArray(list)) return;
        for (const p of list) {
          if (!p || typeof p !== 'object') continue;
          if (p.options && typeof p.options === 'object') {
            if (typeof p.options.cache === 'string') {
              p.options.cache = rewriteCachePath(p.options.cache, cacheBase, 'plugin-cache');
            }
            if (typeof p.options.cacheLocation === 'string') {
              p.options.cacheLocation = rewriteCachePath(p.options.cacheLocation, cacheBase, 'plugin-cache');
            }
            if (typeof p.options.cacheDirectory === 'string') {
              p.options.cacheDirectory = rewriteCachePath(p.options.cacheDirectory, cacheBase, 'plugin-cache');
            }
          }
        }
      };
      patchPluginList(config.plugins);
      if (config.optimization && Array.isArray(config.optimization.minimizer)) {
        patchPluginList(config.optimization.minimizer);
      }
    } catch {}
    return config;
  }

  const wrappedCache = new WeakMap();
  const origLoad = Module._load;

  Module._load = function patchedModuleLoad(request, parent, isMain) {
    const exported = origLoad.apply(this, arguments);
    if (request === 'webpack' && typeof exported === 'function') {
      if (wrappedCache.has(exported)) return wrappedCache.get(exported);
      const wtRoot = findSymlinkedWorktreeRoot(process.env.GB_WORKTREE_PATH || process.cwd());
      if (!wtRoot) return exported;

      const proxy = new Proxy(exported, {
        apply(target, thisArg, argList) {
          try {
            if (argList.length > 0 && argList[0]) {
              const nextArgs = argList.slice();
              nextArgs[0] = patchWebpackConfig(nextArgs[0], wtRoot);
              return Reflect.apply(target, thisArg, nextArgs);
            }
          } catch {}
          return Reflect.apply(target, thisArg, argList);
        },
      });
      wrappedCache.set(exported, proxy);
      return proxy;
    }
    return exported;
  };
})();
