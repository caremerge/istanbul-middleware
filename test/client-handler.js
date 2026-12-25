/*jslint nomen: true */
var assert = require('assert'),
    fs = require('fs'),
    http = require('http'),
    os = require('os'),
    path = require('path'),
    express = require('express'),
    mkdirp = require('mkdirp'),
    rimraf = require('rimraf'),
    async = require('async'),
    im = require('../index'),
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'istanbul-client-handler-')),
    publicDir = path.join(baseDir, 'public'),
    outsideFile = path.join(baseDir, 'outside.js');

function marker(name) {
    return 'source:' + name;
}

function script(name) {
    return 'function probe() { return "' + marker(name) + '"; }\n';
}

function get(port, requestPath, cb) {
    http.get({ host: '127.0.0.1', port: port, path: requestPath }, function (res) {
        var body = '';
        res.setEncoding('utf8');
        res.on('data', function (chunk) { body += chunk; });
        res.on('end', function () { cb(null, body); });
    }).on('error', cb);
}

function expectServed(port, requestPath, name) {
    return function (cb) {
        get(port, requestPath, function (err, body) {
            if (err) { return cb(err); }
            assert.ok(body.indexOf(marker(name)) >= 0, requestPath + ' should be served from the client root');
            cb();
        });
    };
}

function expectNotServed(port, requestPath, name) {
    return function (cb) {
        get(port, requestPath, function (err, body) {
            if (err) { return cb(err); }
            assert.ok(body.indexOf(marker(name)) < 0, requestPath + ' should not be served from outside the client root');
            cb();
        });
    };
}

mkdirp.sync(path.join(publicDir, 'sub'));
mkdirp.sync(path.join(baseDir, 'public-other'));
fs.writeFileSync(path.join(publicDir, 'ok.js'), script('in-root'));
fs.writeFileSync(path.join(publicDir, 'sub', 'nested.js'), script('nested'));
fs.writeFileSync(outsideFile, script('outside'));
fs.writeFileSync(path.join(baseDir, 'public-other', 'extra.js'), script('sibling'));

im.hookLoader(baseDir);

var app = express();
app.use(im.createClientHandler(publicDir));

var server = app.listen(0, '127.0.0.1', function () {
    var port = server.address().port;
    async.series([
        expectServed(port, '/ok.js', 'in-root'),
        expectServed(port, '/sub/nested.js', 'nested'),
        expectServed(port, '/./ok.js', 'in-root'),
        expectServed(port, '/sub/../ok.js', 'in-root'),
        expectNotServed(port, '/../outside.js', 'outside'),
        expectNotServed(port, '/sub/../../outside.js', 'outside'),
        expectNotServed(port, '/../outside.js?cache=1', 'outside'),
        expectNotServed(port, '/../public-other/extra.js', 'sibling'),
        expectNotServed(port, '/' + outsideFile, 'outside'),
        expectNotServed(port, '/%2e%2e/outside.js', 'outside')
    ], function (err) {
        server.close();
        rimraf.sync(baseDir);
        if (err) {
            console.error(err);
            process.exit(1);
        }
        console.log('client handler tests passed');
    });
});
