/*jslint nomen: true */
var assert = require('assert'),
    http = require('http'),
    fs = require('fs'),
    os = require('os'),
    path = require('path'),
    vm = require('vm'),
    childProcess = require('child_process'),
    async = require('async'),
    core = require('../lib/core'),
    handlers = require('../lib/handlers'),
    MARKUP = '<svg onload=alert(1)>',
    LOCAL_CONTENT = 'LOCAL_FILE_CONTENT_7c1e',
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-coverage-')),
    localFile = path.join(tmpDir, 'local.txt'),
    browserFile = path.join(tmpDir, 'browser.js'),
    markupFile = path.join(tmpDir, 'x"><' + MARKUP + '.js'),
    server,
    port;

function request(method, urlPath, body, callback) {
    var data = body ? JSON.stringify(body) : null,
        req = http.request({
            hostname: '127.0.0.1',
            port: port,
            path: urlPath,
            method: method,
            headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
        }, function (res) {
            var chunks = [];
            res.on('data', function (chunk) { chunks.push(chunk); });
            res.on('end', function () { callback(null, res, Buffer.concat(chunks)); });
        });
    req.on('error', callback);
    req.end(data);
}

function post(coverage, callback) {
    request('POST', '/client', coverage, function (err, res) {
        if (err) { return callback(err); }
        assert.strictEqual(res.statusCode, 200);
        callback();
    });
}

function getObject(callback) {
    request('GET', '/object', null, function (err, res, body) {
        callback(err, err ? null : JSON.parse(body.toString('utf8')));
    });
}

function show(file, callback) {
    request('GET', '/show?p=' + encodeURIComponent(file), null, function (err, res, body) {
        callback(err, res, body && body.toString('utf8'));
    });
}

function downloadText(pattern, callback) {
    request('GET', '/download', null, function (err, res, body) {
        if (err) { return callback(err); }
        var zipPath = path.join(tmpDir, 'coverage.zip');
        fs.writeFileSync(zipPath, body);
        callback(null, childProcess.spawnSync('unzip', [ '-p', zipPath, pattern ]).stdout.toString('utf8'));
    });
}

//coverage object as produced in a browser that ran code served by the client handler
function browserCoverage(file) {
    var code = core.getInstrumenter().instrumentSync(fs.readFileSync(file, 'utf8'), file),
        sandbox = {};
    vm.runInNewContext(code, sandbox);
    return JSON.parse(JSON.stringify(sandbox.__coverage__));
}

function testMergesBrowserCoverage(done) {
    post(browserCoverage(browserFile), function (err) {
        if (err) { return done(err); }
        post(browserCoverage(browserFile), function (err) {
            if (err) { return done(err); }
            getObject(function (err, coverage) {
                if (err) { return done(err); }
                assert.strictEqual(coverage[browserFile].path, browserFile);
                assert.strictEqual(coverage[browserFile].s['1'], 2);
                assert.strictEqual(coverage[browserFile].f['1'], 2);
                done();
            });
        });
    });
}

function testIgnoresUninstrumentedFiles(done) {
    var key = '/not-instrumented/' + MARKUP + '.js',
        posted = {};
    posted[key] = {
        path: localFile,
        code: [ 'var covered = true;' ],
        s: {}, f: {}, b: {}, statementMap: {}, fnMap: {}, branchMap: {}
    };
    post(browserCoverage(browserFile), function (err) {
        if (err) { return done(err); }
        post(posted, function (err) {
            if (err) { return done(err); }
            getObject(function (err, coverage) {
                if (err) { return done(err); }
                assert.deepEqual(Object.keys(coverage), [ browserFile ]);
                show(key, function (err, res) {
                    if (err) { return done(err); }
                    assert.strictEqual(res.statusCode, 404);
                    assert.strictEqual(res.headers['content-type'], 'text/plain');
                    downloadText('*', function (err, text) {
                        if (err) { return done(err); }
                        assert.ok(text.indexOf('browser.js') >= 0);
                        assert.strictEqual(text.indexOf(LOCAL_CONTENT), -1);
                        done();
                    });
                });
            });
        });
    });
}

function testIgnoresClientPathAndSource(done) {
    var posted = browserCoverage(browserFile),
        fileCoverage = posted[browserFile];
    fileCoverage.path = localFile;
    fileCoverage.code = [ 'var clientSuppliedSource = 1;' ];
    fileCoverage.statementMap['99'] = fileCoverage.statementMap['1'];
    fileCoverage.s['99'] = 1;
    fileCoverage.s['1'] = '<b>1</b>';
    post(posted, function (err) {
        if (err) { return done(err); }
        getObject(function (err, coverage) {
            if (err) { return done(err); }
            assert.strictEqual(coverage[browserFile].path, browserFile);
            assert.strictEqual(coverage[browserFile].code, undefined);
            assert.strictEqual(coverage[browserFile].s['1'], 0);
            assert.strictEqual(coverage[browserFile].s['99'], undefined);
            show(browserFile, function (err, res, html) {
                if (err) { return done(err); }
                assert.strictEqual(res.statusCode, 200);
                assert.ok(html.indexOf('browserFunction') >= 0);
                assert.strictEqual(html.indexOf('clientSuppliedSource'), -1);
                assert.strictEqual(html.indexOf(LOCAL_CONTENT), -1);
                done();
            });
        });
    });
}

function testEscapesFilePathsInReports(done) {
    post(browserCoverage(markupFile), function (err) {
        if (err) { return done(err); }
        show(markupFile, function (err, res, html) {
            if (err) { return done(err); }
            assert.strictEqual(res.statusCode, 200);
            assert.strictEqual(html.indexOf(MARKUP), -1);
            assert.ok(html.indexOf('&lt;svg onload=alert(1)&gt;') >= 0);
            assert.ok(html.indexOf('show?p=' + encodeURIComponent(tmpDir)) >= 0);
            downloadText('*.html', function (err, text) {
                if (err) { return done(err); }
                assert.ok(text.indexOf('&lt;svg onload=alert(1)&gt;') >= 0);
                assert.strictEqual(text.indexOf(MARKUP), -1);
                done();
            });
        });
    });
}

function withEmptyCoverage(test) {
    return function (done) {
        core.setCoverageObject({});
        test(done);
    };
}

fs.writeFileSync(localFile, LOCAL_CONTENT + '\n');
fs.writeFileSync(browserFile, 'function browserFunction() { return 1; }\nbrowserFunction();\n');
fs.writeFileSync(markupFile, 'var markup = 1;\n');
core.hookLoader(function () { return false; });

server = http.createServer(handlers.createHandler());
server.listen(0, '127.0.0.1', function () {
    port = server.address().port;
    async.series([
        testMergesBrowserCoverage,
        testIgnoresUninstrumentedFiles,
        testIgnoresClientPathAndSource,
        testEscapesFilePathsInReports
    ].map(withEmptyCoverage), function (err) {
        server.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
        if (err) { throw err; }
        console.log('Client coverage tests passed');
    });
});
