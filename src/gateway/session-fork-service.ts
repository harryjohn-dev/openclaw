import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveDefaultAgentId } from "../agents/agent-scope.js";
import { forkSessionFromParent } from "../auto-reply/reply/session-fork.js";
import { loadConfig } from "../config/config.js";
import { cloneSessionEntryForFork, updateSessionStore } from "../config/sessions.js";
import {
  normalizeAgentId,
  parseAgentSessionKey,
  toAgentStoreSessionKey,
} from "../routing/session-key.js";
import { ErrorCodes, errorShape } from "./protocol/index.js";
import {
  loadSessionEntry,
  resolveGatewaySessionStoreTarget,
  resolveSessionStoreKey,
} from "./session-utils.js";
import type { SessionsForkResult } from "./session-utils.types.js";

function invalid(message: string) {
  return errorShape(ErrorCodes.INVALID_REQUEST, message);
}

function unavailable(message: string) {
  return errorShape(ErrorCodes.UNAVAILABLE, message);
}

function resolveForkAgentId(cfg: ReturnType<typeof loadConfig>, sourceKey: string): string {
  const parsed = parseAgentSessionKey(sourceKey);
  return normalizeAgentId(parsed?.agentId ?? resolveDefaultAgentId(cfg));
}

function resolveForkTargetKey(params: {
  cfg: ReturnType<typeof loadConfig>;
  sourceKey: string;
  requestedTargetKey?: string;
}): { ok: true; key: string } | { ok: false; error: ReturnType<typeof errorShape> } {
  const sourceParsed = parseAgentSessionKey(params.sourceKey);
  if (!sourceParsed) {
    return {
      ok: false,
      error: invalid("sessions.fork currently requires an agent-scoped source session"),
    };
  }
  const sourceAgentId = normalizeAgentId(sourceParsed.agentId);
  const requestedTargetKey = params.requestedTargetKey?.trim();
  if (!requestedTargetKey) {
    return { ok: true, key: `agent:${sourceAgentId}:fork:${randomUUID()}` };
  }
  const parsedRequested = parseAgentSessionKey(requestedTargetKey);
  if (parsedRequested && normalizeAgentId(parsedRequested.agentId) !== sourceAgentId) {
    return {
      ok: false,
      error: invalid("fork target must stay within the same agent as the source session"),
    };
  }
  const storeKey = toAgentStoreSessionKey({
    agentId: sourceAgentId,
    requestKey: requestedTargetKey,
    mainKey: params.cfg.session?.mainKey,
  });
  const key = resolveSessionStoreKey({ cfg: params.cfg, sessionKey: storeKey });
  if (key === "global" || key === "unknown") {
    return { ok: false, error: invalid("fork target must be an agent-scoped session") };
  }
  return { ok: true, key };
}

export async function performGatewaySessionFork(params: {
  sourceKey: string;
  targetKey?: string;
}): Promise<
  { ok: true; result: SessionsForkResult } | { ok: false; error: ReturnType<typeof errorShape> }
> {
  const cfg = loadConfig();
  const sourceKey = params.sourceKey.trim();
  if (!sourceKey) {
    return { ok: false, error: invalid("sourceKey required") };
  }
  const {
    entry: sourceEntry,
    canonicalKey: sourceCanonicalKey,
    storePath,
  } = loadSessionEntry(sourceKey);
  if (!sourceEntry?.sessionId) {
    return { ok: false, error: invalid(`session not found: ${sourceKey}`) };
  }

  const targetKeyResult = resolveForkTargetKey({
    cfg,
    sourceKey: sourceCanonicalKey,
    requestedTargetKey: params.targetKey,
  });
  if (!targetKeyResult.ok) {
    return targetKeyResult;
  }
  const targetCanonicalKey = targetKeyResult.key;
  if (targetCanonicalKey === sourceCanonicalKey) {
    return { ok: false, error: invalid("fork target must differ from the source session") };
  }

  const agentId = resolveForkAgentId(cfg, sourceCanonicalKey);
  const forked = forkSessionFromParent({
    parentEntry: sourceEntry,
    agentId,
    sessionsDir: path.dirname(storePath),
  });
  if (!forked) {
    return {
      ok: false,
      error: unavailable("unable to fork the source session transcript"),
    };
  }

  const persisted = await updateSessionStore(storePath, (store) => {
    const target = resolveGatewaySessionStoreTarget({
      cfg,
      key: targetCanonicalKey,
      scanLegacyKeys: true,
      store,
    });
    for (const key of target.storeKeys) {
      if (store[key]) {
        return {
          ok: false as const,
          error: invalid(`session already exists: ${target.canonicalKey}`),
        };
      }
    }
    const nextEntry = cloneSessionEntryForFork({
      baseEntry: sourceEntry,
      sourceKey: sourceCanonicalKey,
      sessionId: forked.sessionId,
      sessionFile: forked.sessionFile,
    });
    store[target.canonicalKey] = nextEntry;
    return { ok: true as const, entry: nextEntry, key: target.canonicalKey };
  });

  if (!persisted.ok) {
    // Store update rejected (e.g. target key was created by another process).
    // Remove the branched transcript we created so it does not stay as an orphan.
    try {
      if (fs.existsSync(forked.sessionFile)) {
        fs.unlinkSync(forked.sessionFile);
      }
    } catch {
      // Best-effort cleanup; log and continue with error response.
    }
    return { ok: false, error: persisted.error };
  }

  return {
    ok: true,
    result: {
      ok: true,
      path: storePath,
      key: persisted.key,
      sourceKey: sourceCanonicalKey,
      entry: persisted.entry,
    },
  };
}
