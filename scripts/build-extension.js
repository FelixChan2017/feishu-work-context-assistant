import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
await fs.copyFile(
  path.join(root, "public", "styles.css"),
  path.join(root, "chrome-extension", "styles.css"),
);
await fs.rm(path.join(root, "chrome-extension", "app.js"), { force: true });
