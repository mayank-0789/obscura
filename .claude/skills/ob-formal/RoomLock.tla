---------------------------- MODULE RoomLock ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES at, tab, live, holder, mail, disk, away, noticed, wrong
vars == <<at, tab, live, holder, mail, disk, away, noticed, wrong>>

Tabs == {"left", "right"}
Tries == 1..3

Init == /\ at = [a \in Tries |-> "new"] /\ tab = [a \in Tries |-> "none"]
        /\ disk = [a \in Tries |-> "none"]
        /\ live = {} /\ holder = {} /\ mail = {} /\ away = {} /\ noticed = {} /\ wrong = {}

Go(a, step) == at' = [at EXCEPT ![a] = step]

Start(a, t) == /\ at[a] = "new" /\ \A b \in live : tab[b] # t
               /\ Go(a, "signing") /\ tab' = [tab EXCEPT ![a] = t] /\ live' = live \cup {a}
               /\ UNCHANGED <<holder, mail, disk, away, noticed, wrong>>

Answer(a) == /\ at[a] = "signing" /\ Go(a, "verifying")
             /\ UNCHANGED <<tab, live, holder, mail, disk, away, noticed, wrong>>

Verified(a) == /\ at[a] = "verifying" /\ Go(a, IF a \in live THEN "asking" ELSE "over")
               /\ IF a \in live \/ Fault = "Chatty"
                     THEN mail' = mail \cup (Tabs \ {tab[a]})
                     ELSE mail' = mail
               /\ wrong' = IF a \notin live /\ mail' # mail THEN wrong \cup {"told"} ELSE wrong
               /\ UNCHANGED <<tab, live, holder, disk, away, noticed>>

\* The browser may grant a request in the moment it's cancelled.
Grant(a) == /\ at[a] = "asking" /\ holder = {}
            /\ Go(a, IF a \in live THEN "holding" ELSE "over")
            /\ holder' = IF a \in live \/ Fault = "Leak" THEN {a} ELSE holder
            /\ UNCHANGED <<tab, live, mail, disk, away, noticed, wrong>>

Refuse(a) == /\ at[a] = "asking"
             /\ IF a \in live /\ Fault = "NoLock"
                   THEN Go(a, "holding") /\ UNCHANGED live
                   ELSE Go(a, "over") /\ live' = live \ {a}
             /\ UNCHANGED <<tab, holder, mail, disk, away, noticed, wrong>>

Save(a) == /\ at[a] = "holding"
           /\ IF a \in live \/ Fault = "Blind"
                 THEN Go(a, "saving") /\ disk' = [disk EXCEPT ![a] = "under way"]
                 ELSE Go(a, "over") /\ UNCHANGED disk
           /\ wrong' = IF a \notin live /\ disk' # disk THEN wrong \cup {"saved"} ELSE wrong
           /\ UNCHANGED <<tab, live, holder, mail, away, noticed>>

\* Once the browser has accepted a save, nothing can take it back.
Disk(a) == /\ \/ disk[a] = "under way" /\ \E next \in {"accepted", "stopped"} : disk' = [disk EXCEPT ![a] = next]
              \/ disk[a] = "accepted" /\ disk' = [disk EXCEPT ![a] = "saved"]
           /\ UNCHANGED <<at, tab, live, holder, mail, away, noticed, wrong>>

Stop(a) == /\ live' = live \ {a} /\ holder' = holder \ {a}
           /\ disk' = IF disk[a] = "under way" /\ Fault # "SaveGoesOn" THEN [disk EXCEPT ![a] = "stopped"] ELSE disk
           /\ at' = IF at[a] = "open" THEN [at EXCEPT ![a] = "over"] ELSE at

Publish(a) == /\ at[a] = "saving" /\ disk[a] \in {"saved", "stopped"}
              /\ IF a \in live /\ a \notin noticed
                    THEN Go(a, "open") /\ UNCHANGED <<live, holder>>
                    ELSE Go(a, "over") /\ live' = live \ {a} /\ holder' = holder \ {a}
              /\ wrong' = IF at'[a] = "open" /\ a \in away THEN wrong \cup {"late"} ELSE wrong
              /\ UNCHANGED <<tab, mail, disk, away, noticed>>

\* Cancel, a wallet change, the lock button, leaving the page and the time limit all end here.
End(a) == /\ a \in live /\ Stop(a) /\ UNCHANGED <<tab, mail, away, noticed, wrong>>

Hear(t) == /\ t \in mail /\ mail' = mail \ {t}
           /\ IF \E a \in holder : tab[a] = t
                 THEN Stop(CHOOSE a \in holder : tab[a] = t)
                 ELSE UNCHANGED <<at, live, holder, disk>>
           /\ UNCHANGED <<tab, away, noticed, wrong>>

\* Fifteen minutes pass at once, for example because the computer slept.
Sleep == /\ away' = {a \in Tries : at[a] \in {"verifying", "asking", "holding", "saving", "open"}}
         /\ noticed' = {a \in away' : Fault # "LateClock" \/ at[a] # "verifying"}
         /\ UNCHANGED <<at, tab, live, holder, mail, disk, wrong>>

Next == \/ \E a \in Tries : \/ \E t \in Tabs : Start(a, t)
                            \/ Answer(a) \/ Verified(a) \/ Grant(a) \/ Refuse(a)
                            \/ Save(a) \/ Disk(a) \/ Publish(a) \/ End(a)
        \/ \E t \in Tabs : Hear(t)
        \/ Sleep
Spec == Init /\ [][Next]_vars

OneRoomOpen == Cardinality({a \in Tries : at[a] = "open"}) <= 1
OpenHoldsTheLock == \A a \in Tries : at[a] = "open" => holder = {a}
NothingLeaks == holder \subseteq live
NeverOpensLate == "late" \notin wrong
NothingSavedAfterTheEnd == "saved" \notin wrong /\ \A a \in Tries \ live : disk[a] # "under way"
OnlyLiveTriesAskOthers == "told" \notin wrong
=========================================================================
