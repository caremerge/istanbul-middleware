/*
 Copyright (c) 2013, Yahoo! Inc.  All rights reserved.
 Copyrights licensed under the New BSD License. See the accompanying LICENSE file for terms.
 */
var path = require('path'),
    istanbul = require('istanbul'),
    hook = istanbul.hook,
    Report = istanbul.Report,
    utils = istanbul.utils,
    Instrumenter = istanbul.Instrumenter,
    instrumenter = null,
    TreeSummarizer = istanbul.TreeSummarizer,
    baselineCoverage = {},
    instrumentedFiles = {},
    hasOwn = Object.prototype.hasOwnProperty;

//single place to get global coverage object
function getCoverageObject() {
    /*jslint nomen: true */
    global.__coverage__ = global.__coverage__ || {};
    return global.__coverage__;
}

function setCoverageObject(value) {
  global.__coverage__ = value;
}

//returns a matcher that returns all JS files under root
//except when the file is anywhere under `node_modules`
//does not use istanbul.matcherFor() so as to expose
//a synchronous interface
function getRootMatcher(root) {
    return function (file) {
        if (file.indexOf(root) !== 0) { return false; }
        file = file.substring(root.length);
        if (file.indexOf('node_modules') >= 0) { return false; }
        return true;
    };
}

//deep-copy object
function clone(obj) {
    if (!obj) { return obj; }
    return JSON.parse(JSON.stringify(obj));
}
/**
 * save the baseline coverage stats for a file. This baseline is not 0
 * because of mainline code that is covered as part of loading the module
 * @method saveBaseline
 * @param file the file for which baseline stats need to be tracked.
 * @private
 */
function saveBaseline(file) {
    var coverageObject = getCoverageObject(),
        fileCoverage;
    if (coverageObject && coverageObject[file]) {
        fileCoverage = coverageObject[file];
        if (!baselineCoverage[file]) {
            baselineCoverage[file] = {
                s: clone(fileCoverage.s),
                f: clone(fileCoverage.f),
                b: clone(fileCoverage.b)
            };
        }
    }
}
/**
 * overwrites the coverage stats for the global coverage object to restore to baseline
 * @method restoreBaseline
 */
function restoreBaseline() {
    var cov = getCoverageObject(),
        fileCoverage,
        fileBaseline;
    Object.keys(baselineCoverage).forEach(function (file) {
        fileBaseline = baselineCoverage[file];
        if (cov[file]) {
            fileCoverage = cov[file];
            fileCoverage.s = clone(fileBaseline.s);
            fileCoverage.f = clone(fileBaseline.f);
            fileCoverage.b = clone(fileBaseline.b);
        }
    });
    Object.keys(cov).forEach(function (file) {
        if (!baselineCoverage[file]) { //throw it out
            delete cov[file];
        }
    });
}
/**
 * remembers the zero-coverage object of every file this instrumenter produces, whether for
 * `require` on the server or for code sent to the browser. Client coverage is only accepted
 * for these files.
 * @method trackInstrumentedFiles
 * @param instr the instrumenter to track
 * @private
 */
function trackInstrumentedFiles(instr) {
    var instrumentASTSync = instr.instrumentASTSync;
    instr.instrumentASTSync = function () {
        var result = instrumentASTSync.apply(this, arguments),
            fileCoverage = clone(this.lastFileCoverage());
        if (fileCoverage && typeof fileCoverage.path === 'string') {
            //the instrumenter pre-counts hoisted function declarations; clients report those too
            Object.keys(fileCoverage.s).forEach(function (k) { fileCoverage.s[k] = 0; });
            Object.keys(fileCoverage.f).forEach(function (k) { fileCoverage.f[k] = 0; });
            Object.keys(fileCoverage.b).forEach(function (k) {
                fileCoverage.b[k] = fileCoverage.b[k].map(function () { return 0; });
            });
            instrumentedFiles[fileCoverage.path] = fileCoverage;
        }
        return result;
    };
}
/**
 * hooks `require` to add instrumentation to matching files loaded on the server
 * @method hookLoader
 * @param {Function|String} matcherOrRoot one of:
 *      a match function with signature `fn(file)` that returns true if `file` needs to be instrumented
 *      a root path under which all JS files except those under `node_modules` are instrumented
 * @param {Object} opts instrumenter options
 */
function hookLoader(matcherOrRoot, opts) {
    /*jslint nomen: true */
    var matcherFn,
        transformer,
        postLoadHook,
        postLoadHookFn;

    opts = opts || {};
    opts.coverageVariable = '__coverage__'; //force this always

    postLoadHook = opts.postLoadHook;
    if (!(postLoadHook && typeof postLoadHook === 'function')) {
        postLoadHook = function (/* matcher, transformer, verbose */) { return function (/* file */) {}; };
    }
    delete opts.postLoadHook;

    if (typeof matcherOrRoot === 'function') {
        matcherFn = matcherOrRoot;
    } else if (typeof matcherOrRoot === 'string') {
        matcherFn = getRootMatcher(matcherOrRoot);
    } else {
        throw new Error('Argument was not a function or string');
    }

    if (instrumenter) { return; } //already hooked
    instrumenter = new Instrumenter(opts);
    trackInstrumentedFiles(instrumenter);
    transformer = instrumenter.instrumentSync.bind(instrumenter);
    postLoadHookFn = postLoadHook(matcherFn, transformer, opts.verbose);

    hook.hookRequire(matcherFn, transformer, {
        verbose: opts.verbose,
        postLoadHook: function (file) {
            postLoadHookFn(file);
            saveBaseline(file);
        }
    });
}

function getTreeSummary(collector) {
    var summarizer = new TreeSummarizer();
    collector.files().forEach(function (key) {
        summarizer.addFileCoverageSummary(key, utils.summarizeFileCoverage(collector.fileCoverageFor(key)));
    });
    return summarizer.getTreeSummary();
}

function getPathMap(treeSummary) {
    var ret = {};

    function walker(node) {
        ret[node.fullPath()] = node;
        node.children.forEach(function (child) {
            walker(child);
        });
    }
    walker(treeSummary.root);
    return ret;
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function cleanPath(name) {
    var SEP = path.sep || '/';
    return (SEP !== '/') ? name.split(SEP).join('/') : name;
}

//same as istanbul's HtmlReport#getPathHtml, which inserts file names into the page unescaped
function getEscapedPathHtml(node, linkMapper) {
    var parent = node.parent,
        nodePath = [],
        linkPath = [],
        i;

    while (parent) {
        nodePath.push(parent);
        parent = parent.parent;
    }

    for (i = 0; i < nodePath.length; i += 1) {
        linkPath.push('<a href="' + escapeHtml(linkMapper.ancestor(node, i + 1)) + '">' +
            escapeHtml(cleanPath(nodePath[i].relativeName) || 'all files') + '</a>');
    }
    linkPath.reverse();
    return linkPath.length > 0 ? linkPath.join(' / ') + ' ' +
        escapeHtml(cleanPath(node.displayShortName())) : '/';
}

/**
 * creates an istanbul HTML report that HTML-escapes file paths in the page header
 * @method createHtmlReport
 * @param opts options for the istanbul HTML report
 */
function createHtmlReport(opts) {
    var report = Report.create('html', opts);
    report.getPathHtml = getEscapedPathHtml;
    return report;
}

function render(filePath, res, prefix) {
    var collector = new istanbul.Collector(),
        treeSummary,
        pathMap,
        linkMapper,
        outputNode,
        report,
        fileCoverage,
        coverage = getCoverageObject();

    if (!(coverage && Object.keys(coverage).length > 0)) {
        res.setHeader('Content-type', 'text/plain');
        return res.end('No coverage information has been collected'); //TODO: make this a fancy HTML report
    }

    prefix = prefix || '';
    if (prefix.charAt(prefix.length - 1) !== '/') {
        prefix += '/';
    }

    utils.removeDerivedInfo(coverage);

    collector.add(coverage);
    treeSummary = getTreeSummary(collector);
    pathMap = getPathMap(treeSummary);

    filePath = filePath || treeSummary.root.fullPath();

    outputNode = hasOwn.call(pathMap, filePath) ? pathMap[filePath] : null;

    if (!outputNode) {
        res.statusCode = 404;
        res.setHeader('Content-type', 'text/plain');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.end('No coverage for file path [' + filePath + ']');
    }

    linkMapper = {
        hrefFor: function (node) {
            return prefix + 'show?p=' + encodeURIComponent(node.fullPath());
        },
        fromParent: function (node) {
            return this.hrefFor(node);
        },
        ancestor: function (node, num) {
            var i;
            for (i = 0; i < num; i += 1) {
                node = node.parent;
            }
            return this.hrefFor(node);
        },
        asset: function (node, name) {
            return prefix + 'asset/' + name;
        }
    };

    report = createHtmlReport({ linkMapper: linkMapper });
    res.setHeader('Content-type', 'text/html');
    if (outputNode.kind === 'dir') {
        report.writeIndexPage(res, outputNode);
    } else {
        fileCoverage = coverage[outputNode.fullPath()];
        utils.addDerivedInfoForFile(fileCoverage);
        report.writeDetailPage(res, outputNode, fileCoverage);
    }

    return res.end();
}

function isHitCount(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0;
}

function isObject(value) {
    return !!value && typeof value === 'object';
}

//adds hit counts from `added` to `fileCoverage`, only for statements, functions and
//branches that `fileCoverage` already knows about; everything else in `added` is ignored
function addHitCounts(fileCoverage, added) {
    if (!isObject(added)) { return; }
    [ 's', 'f' ].forEach(function (kind) {
        var counts = fileCoverage[kind],
            addedCounts = added[kind];
        if (!isObject(counts) || !isObject(addedCounts)) { return; }
        Object.keys(counts).forEach(function (key) {
            if (hasOwn.call(addedCounts, key) && isHitCount(addedCounts[key])) {
                counts[key] += addedCounts[key];
            }
        });
    });
    if (!isObject(fileCoverage.b) || !isObject(added.b)) { return; }
    Object.keys(fileCoverage.b).forEach(function (key) {
        var counts = fileCoverage.b[key],
            addedCounts = hasOwn.call(added.b, key) ? added.b[key] : null,
            i;
        if (!Array.isArray(counts) || !Array.isArray(addedCounts)) { return; }
        for (i = 0; i < counts.length; i += 1) {
            if (isHitCount(addedCounts[i])) {
                counts[i] += addedCounts[i];
            }
        }
    });
}

/**
 * merges hit counts posted by a client into the global coverage object. Only files that
 * are already covered, or that the instrumenter produced (e.g. for the browser), are accepted;
 * file paths, source code and statement/function/branch maps always come from the server.
 * @method mergeClientCoverage
 * @param obj the coverage object posted by the client
 */
function mergeClientCoverage(obj) {
    if (!isObject(obj)) { return; }
    var coverage = getCoverageObject();
    Object.keys(obj).forEach(function (filePath) {
        var fileCoverage;
        if (hasOwn.call(coverage, filePath)) {
            fileCoverage = coverage[filePath];
        } else if (hasOwn.call(instrumentedFiles, filePath)) {
            fileCoverage = clone(instrumentedFiles[filePath]);
        } else {
            return;
        }
        addHitCounts(fileCoverage, obj[filePath]);
        coverage[filePath] = fileCoverage;
    });
}


module.exports = {
    getCoverageObject: getCoverageObject,
    setCoverageObject: setCoverageObject,
    getInstrumenter: function () { return instrumenter; },
    restoreBaseline: restoreBaseline,
    hookLoader: hookLoader,
    render: render,
    createHtmlReport: createHtmlReport,
    mergeClientCoverage: mergeClientCoverage
};


