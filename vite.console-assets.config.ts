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

type CombinedPublicSdkReceipt = PublicPackageReceipt & {
  companionPackages: Record<string, PublicPackageReceipt>;
};

const PINNED_SDK_VERSION = "0.5.2";
const AGENT_SDK = "@honua/studio-agent-sdk";
const SDK_PACKAGE = "@honua/sdk-js";
const lockPackages = JSON.parse(readFileSync(resolve("package-lock.json"), "utf8")).packages as Record<
  string,
  { dependencies?: Record<string, string>; name?: string; version?: string; integrity?: string; resolved?: string }
>;

// Verify each installed public Honua package against its registry archive and lockfile.
// These receipts identify package bytes; installed workflow qualification is separate.
const sdkReceiptBytes = readFileSync(resolve("scripts/sdk-public-receipt.json"));
const sdkReceiptSha256 = "491df2c6ec335faa0107d66f8292747227f5e23429ccf78d30ee4673a058664e";
if (createHash("sha256").update(sdkReceiptBytes).digest("hex") !== sdkReceiptSha256)
  throw new Error("The public SDK receipt changed without explicit qualification.");
const sdkReceipt = JSON.parse(sdkReceiptBytes.toString("utf8")) as CombinedPublicSdkReceipt;

function verifyPublicPackage(
  installName: string,
  receipt: PublicPackageReceipt | undefined,
  packageName = installName,
  version = PINNED_SDK_VERSION,
): PublicPackageReceipt {
  if (!receipt) throw new Error(`Release and qualify ${installName} before building Console assets.`);
  const installed = JSON.parse(readFileSync(resolve(`node_modules/${installName}/package.json`), "utf8")) as {
    name?: string;
    version?: string;
  };
  const locked = lockPackages[`node_modules/${installName}`];
  if (
    receipt.name !== packageName ||
    receipt.version !== version ||
    receipt.registry !== "https://registry.npmjs.org" ||
    installed.name !== receipt.name ||
    installed.version !== receipt.version ||
    (installName !== packageName && locked?.name !== packageName) ||
    locked?.version !== receipt.version ||
    locked?.integrity !== receipt.integrity ||
    locked?.resolved !== receipt.tarball
  )
    throw new Error(`The installed ${installName} and lockfile must identify the verified public registry package.`);
  verifySdkPayload(resolve(`node_modules/${installName}`), receipt);
  return receipt;
}

const agentVersion = lockPackages[""]?.dependencies?.[AGENT_SDK]?.match(/^npm:@honua\/sdk-js@(\d+\.\d+\.\d+)$/)?.[1];
if (!agentVersion)
  throw new Error(`Pin the published ${SDK_PACKAGE} candidate as ${AGENT_SDK} before building Console assets.`);
const agentReceipt = verifyPublicPackage(
  AGENT_SDK,
  sdkReceipt.companionPackages?.[AGENT_SDK],
  SDK_PACKAGE,
  agentVersion,
);
const verifiedCompanions = [
  verifyPublicPackage(SDK_PACKAGE, sdkReceipt),
  ...["@honua/app-platform", "@honua/sdk"].map((name) =>
    verifyPublicPackage(name, sdkReceipt.companionPackages?.[name]),
  ),
];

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
              ...agentReceipt,
              installName: AGENT_SDK,
              receiptSha256: sdkReceiptSha256,
              tarballSha256: agentReceipt.artifactSha256,
              sessionSha256: agentReceipt.files["dist/src/studio-agent/session.js"],
              companionPackages: verifiedCompanions.map((receipt) => ({
                name: receipt.name,
                version: receipt.version,
                sourceCommit: receipt.sourceCommit,
                tarball: receipt.tarball,
                integrity: receipt.integrity,
                tarballSha256: receipt.artifactSha256,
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
