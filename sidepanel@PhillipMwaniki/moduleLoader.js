// Loads widget files from any folder, with require() relative to that
// folder. Cinnamon 6.8 dropped fileUtils.requireModule and its own require()
// resolves paths against the applet's root, so widgets from other applets'
// folders can't be loaded through it.
//
// Each file runs in its own function scope. Its top-level var, let, const,
// function and class declarations become its exports, as they did with
// requireModule; module.exports, if a file sets it, wins. A ModuleScope
// caches every file it loads, so dropping the scope unloads the lot.

const Gio = imports.gi.Gio;

// Top-level declarations only: anything indented is inside a block.
const DECLARATION = /^(?:var|let|const|function\*?|class|async\s+function\*?)\s+([A-Za-z_$][\w$]*)/gm;

function exportedNames(source) {
    const names = new Set();
    for (const match of source.matchAll(DECLARATION))
        names.add(match[1]);
    return [...names];
}

function readText(path) {
    const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
    return new TextDecoder().decode(bytes);
}

function joinPath(dir, relative) {
    const parts = dir.split('/');
    for (const part of relative.split('/')) {
        if (part === '..')
            parts.pop();
        else if (part !== '.' && part !== '')
            parts.push(part);
    }
    return parts.join('/');
}

function dirname(path) {
    return path.slice(0, path.lastIndexOf('/'));
}

// Same non-relative names Cinnamon's require() accepts.
function requireGlobal(name) {
    if (name.startsWith('gi.'))
        return imports.gi[name.slice(3)];
    for (const prefix of ['ui', 'misc', 'perf']) {
        if (name.startsWith(`${prefix}.`))
            return imports[prefix][name.slice(prefix.length + 1)];
    }
    return imports[name];
}

var ModuleScope = class ModuleScope {
    constructor() {
        this._cache = new Map();
    }

    // Loads an absolute path, or returns the copy already loaded.
    load(path) {
        if (!path.endsWith('.js'))
            path += '.js';
        if (this._cache.has(path))
            return this._cache.get(path);

        const source = readText(path);
        const names = exportedNames(source);
        const module = { exports: {} };
        // Cached before running, so files that require each other get the
        // partial exports instead of recursing forever.
        this._cache.set(path, module.exports);

        const dir = dirname(path);
        const require = name => name.startsWith('./') || name.startsWith('../')
            ? this.load(joinPath(dir, name))
            : requireGlobal(name);
        const collect = names
            .map(name => `${JSON.stringify(name)}: typeof ${name} === 'undefined' ? undefined : ${name}`)
            .join(', ');
        // sourceURL keeps the real file name in stack traces.
        const body = `${source}\n;return { ${collect} };\n//# sourceURL=${path}`;

        let declared;
        try {
            declared = new Function('require', 'module', 'exports', body)(require, module, module.exports);
        } catch (e) {
            this._cache.delete(path);
            throw e;
        }

        const replaced = module.exports !== this._cache.get(path) || Object.keys(module.exports).length > 0;
        const result = replaced ? module.exports : declared;
        this._cache.set(path, result);
        return result;
    }

    unload() {
        this._cache.clear();
    }
};
