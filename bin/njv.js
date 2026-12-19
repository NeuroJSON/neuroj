#!/usr/bin/env node
/**
 * njv.js - BJData/Binary JSON viewer with SOA support (a JavaScript port of neuroj's njv)
 *
 *   node njv.js file.bjd [--max-data 100] [--max-str 200] [--debug] [--big-endian]
 *
 * As a module: const njv = require('./njv.js'); console.log(njv(bytes, {maxData: 100}));
 * In a web page (<script src="njv.js">): the global njv(bytes, options) returns the same text.
 *
 * The text is that of njv (Perl) and njv.py: objects and lists as indented JSON-like text,
 * typed N-D arrays as <[dims] row: [first values]...>, long arrays as <N values: [...]...>,
 * structure-of-arrays (BJData Draft 4) as <SOA column|row dims=[...]> [records], extensions
 * as <ext:id:hex>. Options: maxData (100), maxStr (200), bigEndian (false), debug (false).
 *
 * Copyright (c) 2026 Qianqian Fang <q.fang at neu.edu>. BSD 3-Clause License (see LICENSE).
 */
(function (root, factory) {
    var njv = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = njv;
        if (typeof require === 'function' && require.main === module) njv.main(process.argv.slice(2));
    } else {
        root.njv = njv;
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function njv(buf, opt) {
        opt = opt || {};
        var MAXD = opt.maxData !== undefined ? opt.maxData : 100, MAXS = opt.maxStr !== undefined ? opt.maxStr : 200;
        var LE = !opt.bigEndian, logs = opt.debug ? [] : null;
        var b = buf instanceof Uint8Array ? buf : new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
        var pos = 0, depth = 0;
        var M = {i: [1, 'Int8'], U: [1, 'Uint8'], I: [2, 'Int16'], u: [2, 'Uint16'], l: [4, 'Int32'], m: [4, 'Uint32'],
                 L: [8, 'BigInt64'], M: [8, 'BigUint64'], h: [2, 'Uint16'], d: [4, 'Float32'], D: [8, 'Float64'], C: [1, 'Uint8'], B: [1, 'Uint8']};
        var INT = 'iUIulmLM', NUM = INT + 'hdD', FIXED = NUM + 'CB';

        function log(msg) { if (logs) logs.push('# ' + ('      ' + pos).slice(-6) + ': ' + new Array(depth + 1).join('  ') + msg); }
        function rem() { return b.length - pos; }
        function peek() { return pos < b.length ? String.fromCharCode(b[pos]) : ''; }
        function rd(n) { if (pos + n > b.length) throw new Error('EOF at ' + pos); var r = b.subarray(pos, pos + n); pos += n; return r; }
        function rc() { return String.fromCharCode(rd(1)[0]); }
        function half(v) {
            var s = (v >> 15) & 1, e = (v >> 10) & 31, m = v & 1023;
            return e === 0 && m === 0 ? 0 : e === 31 ? (m === 0 ? (s ? -Infinity : Infinity) : NaN)
                : (1 - 2 * s) * (e ? (1 + m / 1024) * Math.pow(2, e - 15) : m / 1024 * Math.pow(2, -14));
        }
        function num(mk, at) {
            var t = M[mk], o = at === undefined ? pos : at;
            if (o + t[0] > b.length) throw new Error('EOF at ' + o);
            if (at === undefined) pos += t[0];
            var v = dv['get' + t[1]](o, LE);
            return mk === 'h' ? half(v) : v;
        }
        function rint(mk) { return Number(num(mk === undefined ? rc() : mk)); }
        function str(bytes) {
            try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch (e) { return String.fromCharCode.apply(null, bytes); }
        }
        function rstr() { var n = rint(); return n ? str(rd(n)) : ''; }
        function dims() {
            var et, c, d = [];
            if (peek() === '$') { rd(1); et = rc(); }
            if (peek() === '#') { rd(1); c = rint(); }
            if (c && et) { for (var k = 0; k < c; k++) d.push(Number(num(et))); }
            else if (c) { for (var k2 = 0; k2 < c; k2++) d.push(rint()); }
            else { while (peek() !== ']') d.push(value()); rd(1); }
            log('dims: ' + d.join(' '));
            return d;
        }
        function preview(mk, n, size, tag) {
            var p = [];
            for (var q = 0; q < 8; q++) p.push(num(mk));
            pos += (n - 8) * size;
            return {raw: '<' + tag + '[' + p.slice(0, 4).map(n2s).join(',') + ']...>'};
        }
        function typed(mk, c) {
            if (/^[TF]$/.test(mk)) { var a = []; for (var k = 0; k < c; k++) a.push({bool: rc() === 'T'}); return a; }
            var sz = M[mk][0];
            if (c * sz > rem()) return {raw: '<truncated>'};
            if (c > MAXD) return preview(mk, c, sz, c + ' values: ');
            var r = [];
            for (var k3 = 0; k3 < c; k3++) r.push(num(mk));
            return r;
        }
        function sfield() {
            var mk = peek();
            if (FIXED.indexOf(mk) >= 0) { rd(1); return {type: 'fixed', bytes: M[mk][0], marker: mk}; }
            if (/^[TF]$/.test(mk)) { rd(1); return {type: 'bool', bytes: 1}; }
            if (mk === 'Z') { rd(1); return {type: 'null', bytes: 0}; }
            if (/^[SH]$/.test(mk)) { rd(1); return {type: 'string', bytes: rint(), enc: 'fixed'}; }
            if (mk === '[') {
                rd(1);
                if (peek() === '$') {
                    rd(1);
                    var inner = rc();
                    if (/^[SH]$/.test(inner)) {
                        rd(1);
                        var n = rint(), dict = [];
                        for (var k = 0; k < n; k++) dict.push(rstr());
                        return {type: 'string', bytes: n <= 255 ? 1 : n <= 65535 ? 2 : 4, enc: 'dict', dict: dict, im: n <= 255 ? 'U' : n <= 65535 ? 'u' : 'm'};
                    }
                    if (INT.indexOf(inner) >= 0) { rd(1); return {type: 'string', bytes: M[inner][0], enc: 'offset', im: inner}; }
                }
                var el = [], by = 0;
                while (peek() !== ']') {
                    var em = rc();
                    if (FIXED.indexOf(em) >= 0) { el.push({type: 'fixed', bytes: M[em][0], marker: em}); by += M[em][0]; }
                    else if (/^[TF]$/.test(em)) { el.push({type: 'bool', bytes: 1}); by += 1; }
                }
                rd(1);
                return {type: 'array', bytes: by, elems: el};
            }
            if (mk === '{') {
                rd(1);
                var fs = [], bt = 0;
                while (peek() !== '}') { var nm = rstr(), f = sfield(); f.name = nm; fs.push(f); bt += f.bytes; }
                rd(1);
                return {type: 'struct', bytes: bt, fields: fs};
            }
            throw new Error('Unknown schema marker: ' + mk);
        }
        function dfield(f, base, off) {
            var at = base + (off || 0);
            if (f.type === 'fixed') { var v = num(f.marker, at); return f.marker === 'C' ? String.fromCharCode(v) : v; }
            if (f.type === 'bool') return {bool: b[at] === 84};
            if (f.type === 'null') return null;
            if (f.type === 'string') {
                if (f.enc === 'fixed') { var s = b.subarray(at, at + f.bytes), e = s.length; while (e && !s[e - 1]) e--; return str(s.subarray(0, e)); }
                if (f.enc === 'dict') { var x = f.dict[Number(num(f.im, at))]; return x === undefined ? '' : x; }
                var ix = Number(num(f.im, at)), s0 = f.offsets[ix], s1 = f.offsets[ix + 1];
                return s1 > s0 ? str(f.strbuf.subarray(s0, s1)) : '';
            }
            if (f.type === 'array') {
                var a = [], o = 0;
                f.elems.forEach(function (el) { a.push(dfield(el, at, o)); o += el.bytes; });
                return a;
            }
            if (f.type === 'struct') {
                var keys = [], data = {}, o2 = 0;
                f.fields.forEach(function (g) { keys.push(g.name); data[g.name] = dfield(g, at, o2); o2 += g.bytes; });
                return {keys: keys, data: data};
            }
            return null;
        }
        function soa(layout) {
            log('SOA ' + layout + '-major');
            depth++;
            var fs = [], rb = 0;
            while (peek() !== '}') { var nm = rstr(), f = sfield(); f.name = nm; fs.push(f); rb += f.bytes; }
            rd(1);
            while (peek() === 'N') rd(1);
            if (rc() !== '#') throw new Error('Expected # after SOA schema at ' + pos);
            var count, d;
            if (peek() === '[') {
                rd(1);
                var cm = peek() === '[';
                if (cm) rd(1);
                d = dims();
                if (cm && peek() === ']') rd(1);
                count = d.reduce(function (p, q) { return p * q; }, 1);
            } else {
                count = rint();
                d = [count];
            }
            var base = pos;
            rd(rb * count);
            fs.filter(function (f) { return f.enc === 'offset'; }).forEach(function (f) {
                f.offsets = [];
                for (var k = 0; k <= count; k++) f.offsets.push(Number(num(f.im)));
                var L = f.offsets[f.offsets.length - 1];
                f.strbuf = L > 0 ? rd(L) : new Uint8Array(0);
            });
            var recs = [], dc = count > MAXD ? 4 : count;
            for (var i = 0; i < dc; i++) {
                var keys = [], data = {}, co = 0;
                fs.forEach(function (f) {
                    keys.push(f.name);
                    data[f.name] = dfield(f, base, layout === 'column' ? co + i * f.bytes : i * rb + co);
                    co += layout === 'column' ? f.bytes * count : f.bytes;
                });
                recs.push({keys: keys, data: data});
            }
            depth--;
            if (count > MAXD) {
                return {raw: '<SOA ' + layout + ' dims=[' + d.join(' ') + ']: ' + recs.map(function (r) { return fmt(r); }).join(', ') + ', ... (' + (count - 4) + ' more)>'};
            }
            return {soa: layout, dims: d, records: recs};
        }
        function arr() {
            depth++;
            var et, c;
            if (peek() === '$') {
                rd(1);
                et = rc();
                log('type: ' + et);
                if (et === '{') { depth--; return soa('row'); }
            }
            if (peek() === '#') {
                rd(1);
                if (peek() === '[') {
                    rd(1);
                    var col = peek() === '[';
                    if (col) rd(1);
                    var d = dims();
                    if (col && peek() === ']') rd(1);
                    var tot = d.reduce(function (p, q) { return p * q; }, 1), sz = M[et][0], ord = col ? 'col' : 'row';
                    depth--;
                    if (tot * sz > rem()) return {raw: '<[' + d.join(' ') + '] ' + ord + ': truncated>'};
                    if (tot > MAXD) return preview(et, tot, sz, '[' + d.join(' ') + '] ' + ord + ': ');
                    var r = [];
                    for (var k = 0; k < tot; k++) r.push(num(et));
                    return r;
                }
                c = rint();
                log('count: ' + c);
            }
            var out;
            if (c !== undefined && et !== undefined) out = typed(et, c);
            else {
                out = [];
                if (c !== undefined) { for (var k2 = 0; k2 < c; k2++) out.push(value()); }
                else { while (peek() !== ']') out.push(value()); rd(1); }
            }
            depth--;
            return out;
        }
        function obj() {
            depth++;
            var et, c;
            if (peek() === '$') {
                rd(1);
                et = rc();
                log('type: ' + et);
                if (et === '{') { depth--; return soa('column'); }
            }
            if (peek() === '#') { rd(1); c = rint(); log('count: ' + c); }
            var keys = [], data = {};
            function kv() { var k = str(rd(rint())); log('key: ' + k); keys.push(k); data[k] = et !== undefined ? num(et) : value(); }
            if (c !== undefined) { for (var k3 = 0; k3 < c; k3++) kv(); }
            else { while (peek() !== '}') kv(); rd(1); }
            depth--;
            return {keys: keys, data: data};
        }
        function ext() {
            var id = rint(), n = rint();
            var h = Array.prototype.map.call(rd(n), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
            return {raw: '<ext:' + id + ':' + h + '>'};
        }
        function value() {
            var mk = rc(), code = mk.charCodeAt(0);
            log('marker: ' + (code >= 32 && code < 127 ? mk : ('0' + code.toString(16)).slice(-2)));
            if (mk === 'Z') return null;
            if (mk === 'N') return value();
            if (mk === 'T') return {bool: true};
            if (mk === 'F') return {bool: false};
            if (NUM.indexOf(mk) >= 0) return num(mk);
            if (mk === 'C') return String.fromCharCode(rd(1)[0]);
            if (mk === 'B') return rd(1)[0];
            if (mk === 'S') return rstr();
            if (mk === 'H') return 'HighPrec(' + rstr() + ')';
            if (mk === 'E') return ext();
            if (mk === '[') { log('array ['); return arr(); }
            if (mk === '{') { log('object {'); return obj(); }
            throw new Error("Unknown marker '" + mk + "' at " + (pos - 1));
        }
        function n2s(v) {
            if (typeof v === 'bigint') return v.toString();
            if (Number.isInteger(v)) return String(v);
            if (!isFinite(v)) return isNaN(v) ? 'NaN' : (v > 0 ? 'Inf' : '-Inf');
            return String(Number(v.toPrecision(15)));           // as Perl prints a double
        }
        function fmt(v, ind) {
            ind = ind || 0;
            var pad = new Array(ind + 1).join('  ');
            if (v === null || v === undefined) return 'null';
            if (typeof v === 'number' || typeof v === 'bigint') return n2s(v);
            if (typeof v === 'boolean') return v ? 'true' : 'false';
            if (typeof v === 'string') {
                var s = v.length > MAXS ? v.slice(0, MAXS / 2) + '...' + v.slice(-MAXS / 2) : v;
                return '"' + s.replace(/"/g, '\\"') + '"';
            }
            if (v.raw !== undefined) return v.raw;
            if (v.bool !== undefined) return v.bool ? 'true' : 'false';
            if (Array.isArray(v)) {
                if (!v.length) return '[]';
                if (v.length > MAXD) return '<array[' + v.length + ']: [' + v.slice(0, 4).map(function (x) { return fmt(x); }).join(', ') + ']...>';
                var sh = '[' + v.map(function (x) { return fmt(x); }).join(', ') + ']';
                var nested = v.some(function (x) { return x && typeof x === 'object' && x.bool === undefined && x.raw === undefined; });
                if (v.length <= 10 && sh.length < 80 && !nested) return sh;
                return '[\n' + v.map(function (x) { return pad + '  ' + fmt(x, ind + 1); }).join(',\n') + '\n' + pad + ']';
            }
            if (v.soa) {
                return '<SOA ' + v.soa + ' dims=[' + v.dims.join(' ') + ']> [\n'
                    + v.records.map(function (r) { return pad + '  ' + fmt(r, ind + 1); }).join(',\n') + '\n' + pad + ']';
            }
            var keys = v.keys || Object.keys(v).sort(), data = v.keys ? v.data : v;   // (JSON input: keys sorted, as njv)
            if (!keys.length) return '{}';
            if (keys.length > MAXD) return '<object[' + keys.length + ']>';
            return '{\n' + keys.map(function (k) { return pad + '  "' + k + '": ' + fmt(data[k], ind + 1); }).join(',\n') + '\n' + pad + '}';
        }

        // JSON text is shown the same way
        if (b.length >= 2 && (b[0] === 91 || b[0] === 123) && /^[\s"0-9\-\[\{]$/.test(String.fromCharCode(b[1]))) {
            try { return fmt(JSON.parse(str(b))); } catch (e) { /* not JSON: BJData */ }
        }
        var out;
        try {
            out = fmt(value());
            if (rem() > 0) out += '\n\n# ' + rem() + ' bytes remaining';
        } catch (e) {
            var st = pos > 32 ? pos - 32 : 0, en = Math.min(pos + 64, b.length), lines = ['Error at ' + pos + ': ' + e.message, '', '', 'Hex [' + st + ':' + en + ']:'];   // (njv's message ends in its own newline)
            for (var o = st; o < en; o += 16) {
                var c = b.subarray(o, Math.min(o + 16, en));
                lines.push('  ' + ('000' + o).slice(-4) + ': ' + (Array.prototype.map.call(c, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('') + new Array(33).join(' ')).slice(0, 32)
                    + '  ' + Array.prototype.map.call(c, function (x) { return x >= 32 && x < 127 ? String.fromCharCode(x) : '.'; }).join(''));
            }
            out = lines.join('\n');
        }
        return logs && logs.length ? logs.join('\n') + '\n' + out : out;
    }

    njv.main = function (argv) {
        var opt = {}, files = [];
        for (var i = 0; i < argv.length; i++) {
            var a = argv[i];
            if (a === '--max-data') opt.maxData = parseInt(argv[++i], 10);
            else if (a === '--max-str') opt.maxStr = parseInt(argv[++i], 10);
            else if (a === '--debug') opt.debug = true;
            else if (a === '--big-endian' || a === '--be') opt.bigEndian = true;
            else files.push(a);
        }
        if (!files.length) {
            process.stderr.write('Usage: njv.js <file> [--max-data N] [--max-str N] [--debug] [--big-endian]\n');
            process.exit(1);
        }
        var data = require('fs').readFileSync(files[0]);
        process.stdout.write('# File: ' + files[0] + ' (' + data.length + ' bytes)\n\n' + njv(new Uint8Array(data.buffer, data.byteOffset, data.length), opt) + '\n');
    };

    return njv;
}));
