import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { defineConfig } from "vite";

// List the finished build for the service worker. Any change gives it a new version.
function offline() {
  return {
    name: "offline",
    apply: "build" as const,
    closeBundle() {
      // The places are downloaded when someone first looks for one.
      const skip = /^(sw\.js|_headers|.*\.png|places-.*\.txt)$/;
      const files = readdirSync("dist", { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !skip.test(entry.name))
        .map((entry) => `${entry.parentPath}/${entry.name}`.slice("dist".length))
        .sort();
      const worker = readFileSync("web/sw.js", "utf8");
      const hash = createHash("sha256").update(worker);
      for (const file of files) hash.update(file).update(readFileSync(`dist${file}`));
      const list = JSON.stringify(files.map((file) => (file === "/index.html" ? "/" : file)));
      const version = hash.digest("hex").slice(0, 12);
      writeFileSync(
        "dist/sw.js",
        `const version = "${version}";\nconst files = ${list};\n${worker}`,
      );
    },
  };
}

export default defineConfig({ plugins: [offline()] });
