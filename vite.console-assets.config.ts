import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig } from "vite";
import { licenseNotices } from "./scripts/lib/license-notices.mjs";
import { type SdkPayloadReceipt, verifySdkPayload } from "./scripts/lib/verify-sdk-payload.mjs";

type PublicPackageReceipt = SdkPayloadReceipt & {
  name: string;
  version: string;
  registry: string;
  tarball: string;
  integrity: string;
};

const lockPackages = JSON.parse(readFileSync(resolve("package-lock.json"), "utf8")).packages as Record<
  string,
  { version?: string; integrity?: string; resolved?: string }
>;

interface PublicPackageSpec {
  readonly name: string;
  readonly version: string;
  readonly receiptPath: string;
  readonly expectedReceiptSha256: string;
}

// Verify each installed public Honua package against its registry archive and lockfile.
// These receipts identify package bytes; installed workflow qualification is separate.
function verifyPublicPackage({ name, version, receiptPath, expectedReceiptSha256 }: PublicPackageSpec) {
  const receiptBytes = readFileSync(resolve(receiptPath));
  if (createHash("sha256").update(receiptBytes).digest("hex") !== expectedReceiptSha256)
    throw new Error(`The public receipt for ${name} changed without explicit qualification.`);
  const receipt = JSON.parse(receiptBytes.toString("utf8")) as PublicPackageReceipt;
  const installed = JSON.parse(readFileSync(resolve(`node_modules/${name}/package.json`), "utf8")) as {
    name?: string;
    version?: string;
  };
  const locked = lockPackages[`node_modules/${name}`];
  if (
    receipt.name !== name ||
    receipt.version !== version ||
    receipt.registry !== "https://registry.npmjs.org" ||
    installed.name !== receipt.name ||
    installed.version !== receipt.version ||
    locked?.version !== receipt.version ||
    locked?.integrity !== receipt.integrity ||
    locked?.resolved !== receipt.tarball
  )
    throw new Error(`The installed ${name} and lockfile must identify the verified public registry package.`);
  verifySdkPayload(resolve(`node_modules/${name}`), receipt);
  return { receipt, receiptSha256: expectedReceiptSha256 };
}

const PINNED_SDK_VERSION = "0.5.2";
const verifiedSdkJs = verifyPublicPackage({
  name: "@honua/sdk-js",
  version: PINNED_SDK_VERSION,
  receiptPath: "scripts/sdk-public-receipt.json",
  expectedReceiptSha256: "fe7b92c12b0e002749b977237451b9b962f5e0ec4b2813d5ae163c4b686db538",
});
const verifiedAppPlatform = verifyPublicPackage({
  name: "@honua/app-platform",
  version: PINNED_SDK_VERSION,
  receiptPath: "scripts/app-platform-public-receipt.json",
  expectedReceiptSha256: "d614febc8ffa778fe826f376cf0e9b78e9bd80a7b1d49000553e451204345d78",
});
const verifiedSdkCore = verifyPublicPackage({
  name: "@honua/sdk",
  version: PINNED_SDK_VERSION,
  receiptPath: "scripts/sdk-core-public-receipt.json",
  expectedReceiptSha256: "73a50f55daa07c54fc16ff0d37a3312455595ede1a0f8a9540d60cf3b640ee62",
});
const sdkReceipt = verifiedSdkJs.receipt;
const sdkReceiptSha256 = verifiedSdkJs.receiptSha256;

export default defineConfig({
  // Resolve worker and other emitted assets from their module, so the same
  // verified bundle works at Console /_studio/ and below another host prefix.
  base: "./",
  publicDir: false,
  plugins: [
    licenseNotices(),
    {
      name: "console-sdk-provenance",
      closeBundle() {
        const directory = resolve("public/maputnik");
        if (!existsSync(join(directory, "PROVENANCE.json")))
          throw new Error("Build the pinned Maputnik assets before Console assets.");
        const provenance = JSON.parse(readFileSync(join(directory, "PROVENANCE.json"), "utf8"));
        if (provenance.revision !== "66377f5dcf14275e205869f0c6549b2e86d7d879")
          throw new Error("Unexpected Maputnik source revision.");
        const integrationFiles = [
          "scripts/maputnik/host-store.ts",
          "scripts/maputnik/host-entry.jsx",
          "scripts/maputnik/host-layout.css",
          "scripts/maputnik/dependency-overlay.json",
          "scripts/vendor-maputnik.mjs",
        ];
        if (JSON.stringify(Object.keys(provenance.integration).sort()) !== JSON.stringify([...integrationFiles].sort()))
          throw new Error("Maputnik integration provenance is incomplete.");
        for (const path of integrationFiles)
          if (
            provenance.integration[path] !==
            createHash("sha256")
              .update(readFileSync(resolve(path)))
              .digest("hex")
          )
            throw new Error("Rebuild Maputnik assets after integration source changes.");
        const names = readdirSync(directory).sort();
        const expected = [...Object.keys(provenance.files), "PROVENANCE.json"].sort();
        if (JSON.stringify(names) !== JSON.stringify(expected))
          throw new Error("Maputnik asset payload differs from its receipt.");
        for (const name of names) {
          const path = join(directory, name);
          if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())
            throw new Error("Maputnik assets must be regular files.");
          if (name === "PROVENANCE.json") continue;
          const bytes = readFileSync(path);
          const entry = provenance.files[name];
          if (entry.bytes !== bytes.length || entry.sha256 !== createHash("sha256").update(bytes).digest("hex"))
            throw new Error("Maputnik asset hash differs from its receipt.");
        }
        cpSync(directory, resolve("dist-console/maputnik"), { recursive: true });
      },
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "SDK-PROVENANCE.json",
          source: `${JSON.stringify(
            {
              releaseQualified: false,
              kind: "npm-registry",
              integrationQualification: "pending-installed-workspace-journey",
              ...sdkReceipt,
              receiptSha256: sdkReceiptSha256,
              tarballSha256: sdkReceipt.artifactSha256,
              sessionSha256: sdkReceipt.files["dist/src/studio-agent/session.js"],
              companionPackages: [verifiedAppPlatform, verifiedSdkCore].map(({ receipt, receiptSha256 }) => ({
                name: receipt.name,
                version: receipt.version,
                sourceCommit: receipt.sourceCommit,
                tarball: receipt.tarball,
                integrity: receipt.integrity,
                tarballSha256: receipt.artifactSha256,
                receiptSha256,
              })),
            },
            null,
            2,
          )}\n`,
        });
      },
    },
  ],
  worker: { format: "es" },
  build: {
    outDir: "dist-console",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: { entry: "src/console-entry.ts", formats: ["es"], fileName: () => "console.js" },
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css")) ? "style.css" : "[name][extname]",
      },
    },
  },
});
