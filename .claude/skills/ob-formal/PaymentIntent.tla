------------------------- MODULE PaymentIntent -------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES attempt, view, saved, sent, expired, paid, history, cleared
vars == <<attempt, view, saved, sent, expired, paid, history, cleared>>

Init == /\ attempt = 1 /\ view = "created" /\ history = "unknown"
        /\ saved = {} /\ sent = {} /\ expired = {} /\ paid = {} /\ cleared = {}

Look(v) == /\ view' = v
           /\ UNCHANGED <<attempt, saved, sent, expired, paid, history, cleared>>

Prove == /\ view \in {"created", "untouched"} /\ Look("proving")

SavePending == /\ view = "proving"
               /\ saved' = saved \cup {attempt} /\ view' = "armed"
               /\ UNCHANGED <<attempt, sent, expired, paid, history, cleared>>

Broadcast == /\ (view = "armed" \/ (Fault = "Unrecorded" /\ view = "proving"))
             /\ sent' = sent \cup {attempt} /\ view' = "pending"
             /\ UNCHANGED <<attempt, saved, expired, paid, history, cleared>>

Finalize == \E i \in sent \ (expired \cup paid):
              /\ paid' = paid \cup {i}
              /\ UNCHANGED <<attempt, view, saved, sent, expired, history, cleared>>

Expire == /\ attempt \in (saved \ expired)
          /\ expired' = expired \cup {attempt}
          /\ UNCHANGED <<attempt, view, saved, sent, paid, history, cleared>>

ReadHistory == /\ view = "pending"
               /\ history' \in {"lagging", IF attempt \in paid THEN "found"
                                            ELSE IF attempt \in expired THEN "absent" ELSE "lagging"}
               /\ view' = IF history' = "found" THEN "moved" ELSE "pending"
               /\ UNCHANGED <<attempt, saved, sent, expired, paid, cleared>>

Retry == /\ view = "pending" /\ attempt = 1
         /\ IF attempt \in expired
               THEN history = "absent" \/ (Fault = "Stale" /\ history = "lagging")
               ELSE Fault = "Early" /\ history = "lagging"
         /\ cleared' = IF history = "absent" THEN cleared \cup {attempt} ELSE cleared
         /\ attempt' = 2 /\ view' = "untouched" /\ history' = "unknown"
         /\ UNCHANGED <<saved, sent, expired, paid>>

Crash == /\ view # "offline" /\ view' = "offline" /\ history' = "unknown"
         /\ UNCHANGED <<attempt, saved, sent, expired, paid, cleared>>
Recover == /\ view = "offline" /\ Look(IF attempt \in saved THEN "pending" ELSE "created")

Next == Prove \/ SavePending \/ Broadcast \/ Finalize \/ Expire \/ ReadHistory \/ Retry \/ Crash \/ Recover
Spec == Init /\ [][Next]_vars

NoDoublePayment == Cardinality(paid) <= 1
MovedAfterFinality == view = "moved" => attempt \in paid
BroadcastRecorded == sent \subseteq saved
RetryAfterExpiry == attempt = 2 => 1 \in expired
RetryWithFreshHistory == (attempt = 2 /\ 1 \in expired) => 1 \in cleared
=========================================================================
