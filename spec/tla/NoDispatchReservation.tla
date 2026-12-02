-------------------------- MODULE NoDispatchReservation --------------------------
CONSTANT InferFromMissingOperation
VARIABLES key, intent, operation, sandboxGone, brokerProof, launchProof, returned

vars == <<key, intent, operation, sandboxGone, brokerProof, launchProof, returned>>

Init ==
  /\ key = "live"
  /\ intent \in {"tracked_unused", "legacy"}
  /\ operation = "absent"
  /\ sandboxGone = FALSE
  /\ brokerProof = FALSE
  /\ launchProof = FALSE
  /\ returned = FALSE

\* account-broker: publish the intent before an upstream effect can occur.
AdmitDispatch ==
  /\ key = "live" /\ operation = "absent"
  /\ intent' = "possibly_sent"
  /\ operation' = "present"
  /\ UNCHANGED <<key, sandboxGone, brokerProof, launchProof, returned>>

\* account-broker: transport cleanup may retire the row but not its history.
RetireOperation ==
  /\ key = "revoked" /\ operation = "present"
  /\ operation' = "absent"
  /\ UNCHANGED <<key, intent, sandboxGone, brokerProof, launchProof, returned>>

\* account-broker: revocation and reading the intent share one transaction.
Revoke ==
  /\ key' = "revoked"
  /\ brokerProof' = IF InferFromMissingOperation
                     THEN operation = "absent" /\ intent # "legacy"
                     ELSE intent = "tracked_unused"
  /\ UNCHANGED <<intent, operation, sandboxGone, launchProof, returned>>

\* launch backend: Stop or later removal establishes sandbox cessation.
VerifyCessation ==
  /\ sandboxGone' = TRUE
  /\ UNCHANGED <<key, intent, operation, brokerProof, launchProof, returned>>

\* lending-launch: only persist a no-dispatch result once cessation is verified.
RecordProof ==
  /\ brokerProof /\ sandboxGone
  /\ launchProof' = TRUE
  /\ UNCHANGED <<key, intent, operation, sandboxGone, brokerProof, returned>>

\* Restart loses an in-memory receipt. The revoked key and launch proof survive.
Crash ==
  /\ brokerProof' = FALSE
  /\ UNCHANGED <<key, intent, operation, sandboxGone, launchProof, returned>>

\* lending ledger: the stable operation identity makes the write idempotent.
Release ==
  /\ launchProof
  /\ returned' = TRUE
  /\ UNCHANGED <<key, intent, operation, sandboxGone, brokerProof, launchProof>>

Next == AdmitDispatch \/ RetireOperation \/ Revoke \/ VerifyCessation
        \/ RecordProof \/ Crash \/ Release
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ key \in {"live", "revoked"}
  /\ intent \in {"tracked_unused", "legacy", "possibly_sent"}
  /\ operation \in {"present", "absent"}
  /\ \A flag \in {sandboxGone, brokerProof, launchProof, returned}: flag \in BOOLEAN

ReleaseIsSafe ==
  returned => key = "revoked" /\ intent = "tracked_unused" /\ sandboxGone

NoRelease == ~returned
=================================================================================
