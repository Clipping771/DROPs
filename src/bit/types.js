// @ts-check
'use strict';

/**
 * Bit runtime states (Spec Section 4).
 * @typedef {'IDLE'|'SLEEPING'|'WAKING'|'OBSERVING'|'CLASSIFYING'|'PLANNING'|'WAITING_APPROVAL'|'APPLYING'|'VERIFYING'|'ROLLBACK'|'LEARNING'|'PAUSED'|'KILLED'} BitState
 */

/** @type {Readonly<Record<BitState, BitState>>} */
const BIT_STATES = Object.freeze({
  IDLE: 'IDLE',
  SLEEPING: 'SLEEPING',
  WAKING: 'WAKING',
  OBSERVING: 'OBSERVING',
  CLASSIFYING: 'CLASSIFYING',
  PLANNING: 'PLANNING',
  WAITING_APPROVAL: 'WAITING_APPROVAL',
  APPLYING: 'APPLYING',
  VERIFYING: 'VERIFYING',
  ROLLBACK: 'ROLLBACK',
  LEARNING: 'LEARNING',
  PAUSED: 'PAUSED',
  KILLED: 'KILLED',
});

/**
 * Policy gate classifications (Spec Section 8).
 * @typedef {'NEVER'|'REVIEW'|'AUTO'} PolicyClass
 */

/** @type {Readonly<Record<PolicyClass, PolicyClass>>} */
const POLICY_CLASSES = Object.freeze({
  NEVER: 'NEVER',
  REVIEW: 'REVIEW',
  AUTO: 'AUTO',
});

/** Hard constant for v1: learned confidence or config can never auto-enable REVIEW actions. */
const CAN_AUTO_ENABLE = false;
/** Silence or timeout is never approval. */
const SILENCE_IS_APPROVAL = false;

/**
 * @typedef {object} Finding
 * @property {string} id
 * @property {string} kind
 * @property {string} fingerprint
 * @property {number} [fpVersion]
 * @property {'low'|'medium'|'high'|'critical'} severity
 * @property {number} [impactScore]
 * @property {Array<{ file: string, line: number, func: string }>} [frames]
 * @property {number} confidence
 * @property {string} summary
 * @property {string[]} evidence
 * @property {string} detectedAt
 */

/**
 * @typedef {object} Proposal
 * @property {string} proposalId
 * @property {string} findingFingerprint
 * @property {Finding} [finding]
 * @property {string} source - 'template' | 'drops' | 'report-only'
 * @property {string|null} templateId
 * @property {string} action
 * @property {PolicyClass} policyClass
 * @property {string[]} filesChanged
 * @property {string} diffSummary
 * @property {{ ran: boolean, passed: number, failed: number }} tests
 * @property {'pending'|'approved'|'rejected'|'snoozed'|'applied'|'rolled-back'|'rollback-failed'|'expired'|'refused'} status
 * @property {string|null} actor - Approver or rejector role/identifier; null while pending.
 * @property {string} createdAt
 */

/**
 * @typedef {object} AuditRecord
 * @property {string} timestamp
 * @property {string} event
 * @property {string|null} actor - User/approver identifier for human decisions, or 'system'.
 * @property {string|null} proposalId
 * @property {PolicyClass|null} policyClass
 * @property {Record<string, unknown>} details
 */

module.exports = {
  BIT_STATES,
  POLICY_CLASSES,
  CAN_AUTO_ENABLE,
  SILENCE_IS_APPROVAL,
};
