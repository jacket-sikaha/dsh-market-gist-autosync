import z from "@deepseek-ai/schemastery";
export { mergeManifests, restoreBackup } from "./restore.js";
export { validateBackupStrict, collectProfileBackup, serializeBackup, buildBackupEnvelope, unportableDeps, stripMachineLocalDeps, entryText, largestBackupEntries, previewProfileBackup, backupFileTier, isNpmrcPath, remoteRestoreRefusal, } from "./backup.js";
export { installRestoredDeps } from "./install.js";
export { openUploadStore, migrateLegacyUploads, uploadDomainSpec, } from "./storage.js";
export { initProfileContext, activeProfile, SESSION_LOCAL_RECORD, } from "./config.js";
export { analyzeBundles, orphanBundles, removeBundles, findDshInstallDir, INBOX_BUNDLES, } from "./analyze.js";
export { planRestoreFromGist, planBackupNow, pendingPlans } from "./operations.js";
export { readMissing, writeMissing, mergeMissing, clearMissing, missingFromRestore, doInstallMissing, missingFilePath, } from "./missing.js";
export { PlanStore, backupPlanFingerprint, restorePlanFingerprint } from "./plans.js";
export { DEFAULT_REGISTRY, detectHostVersion, manifestFacts, hostCompatibility, createNpmFetcher, publishedVersions, resolveSpec, newestCompatible, planBackup, planRestore, applyBackupAdvice, applyRestoreAdvice, PACKUMENT_NOT_FOUND, } from "./advisor.js";
declare const name = "dsh-market-gist-autosync";
declare const inject: string[];
declare const Config: z<{
    gistApiHost: string;
}>;
declare function apply(ctx: any, rawConfig: any): Promise<void>;
export { name, inject, Config, apply };
