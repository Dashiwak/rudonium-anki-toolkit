// SPDX-License-Identifier: GPL-3.0-only
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { releaseSubjects } = require("../.github/scripts/check-release-assets.cjs");

test("tag and published release checks yield three named, exact-byte subjects", t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rudonium-release-attest-"));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const published = path.join(tmp, "published");
    for (const dir of ["install", "notices", "published"]) fs.mkdirSync(path.join(tmp, dir));
    const version = "1.2.3";
    const artifacts = ["main.js", "manifest.json", "styles.css"].map(name => {
        const bytes = Buffer.from(name + "\r\n");
        fs.writeFileSync(path.join(tmp, "install", name), bytes);
        fs.writeFileSync(path.join(published, name), bytes);
        return { path: name, sha256: createHash("sha256").update(bytes).digest("hex") };
    });
    const proof = path.join(tmp, "notices", "PROVENANCE.json");
    fs.writeFileSync(proof, JSON.stringify({ release: { version }, artifacts }));
    const expected = artifacts.map(entry => ({ asset: entry.path, digest: "sha256:" + entry.sha256 }));
    assert.deepEqual(releaseSubjects(tmp, version), expected);
    assert.deepEqual(releaseSubjects(tmp, version, published), expected);
    assert.throws(() => releaseSubjects(tmp, "1.2.4", published), /release tag/);
    fs.writeFileSync(path.join(published, "styles.css"), "styles.css\n");
    assert.throws(() => releaseSubjects(tmp, version, published), /Published file differs.*styles\.css/);
    fs.unlinkSync(path.join(published, "styles.css"));
    assert.throws(() => releaseSubjects(tmp, version, published), /ENOENT/);
    fs.writeFileSync(path.join(tmp, "install", "main.js"), "unverified");
    assert.throws(() => releaseSubjects(tmp, version), /checksum differs for main\.js/);
    fs.writeFileSync(proof, JSON.stringify({ release: { version }, artifacts: artifacts.slice(1) }));
    assert.throws(() => releaseSubjects(tmp, version), /Incomplete release provenance/);
});
