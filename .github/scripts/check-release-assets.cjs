// SPDX-License-Identifier: GPL-3.0-only
"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function releaseSubjects(directory, tag, published) {
    const provenance = JSON.parse(fs.readFileSync(path.join(directory, "notices", "PROVENANCE.json"), "utf8"));
    const assets = ["main.js", "manifest.json", "styles.css"];
    assert.equal(provenance.release.version, tag, "Verified build version differs from the release tag");
    assert.deepEqual(provenance.artifacts.map(row => row.path).sort(), assets, "Incomplete release provenance");
    return assets.map(asset => {
        const bytes = fs.readFileSync(path.join(directory, "install", asset));
        const digest = createHash("sha256").update(bytes).digest("hex");
        assert.equal(digest, provenance.artifacts.find(row => row.path === asset).sha256,
            "Verified build checksum differs for " + asset);
        if (published) {
            assert.ok(bytes.equals(fs.readFileSync(path.join(published, asset))),
                "Published file differs from the verified build: " + asset);
        }
        return { asset, digest: "sha256:" + digest };
    });
}

if (require.main === module) {
    const { RUNNER_TEMP, GITHUB_REF_NAME, GITHUB_OUTPUT, CHECK_PUBLISHED } = process.env;
    const subjects = releaseSubjects(path.join(RUNNER_TEMP, "review-candidate"), GITHUB_REF_NAME,
        CHECK_PUBLISHED === "true" ? path.join(RUNNER_TEMP, "published") : undefined);
    fs.appendFileSync(GITHUB_OUTPUT, "subjects=" + JSON.stringify(subjects) + "\n");
}

module.exports = { releaseSubjects };
