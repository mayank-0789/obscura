---------------------------- MODULE PaymentList ----------------------------
(* The list of payments on one computer. A try is one press of Pay: one entry,
   one number, one call to Umbra. History can lag, two tries can pick the same
   note, Umbra keeps its own local list and a second computer may pay too.   *)
EXTENDS Naturals, Sequences, FiniteSets
CONSTANTS
  Fault,    \* "None", or the rule that is broken on purpose
  Kind,     \* "send" (found by its number), "withdraw" (by its notes),
            \* "home" (a withdrawal to the wallet that signed), "deposit" (by amount)
  LandBy,   \* the last landing slot is known "before", with the "answer" or "never"
  Want,     \* "once", "twice" (the same payment) or "two" (different ones)
  Tries, Notes, Crashes,
  Other,    \* a second computer pays: "none", "after" (nothing under way here), "during"
  Copy,     \* an older copy comes back: "none", "list" (ours), "all" (Umbra's too)
  Power,    \* a power cut undoes the last write: "none", "list" (ours), "umbra" (its "sent" mark)
  Keeps     \* TRUE: Umbra still lists a payment stopped before sending, as not held

VARIABLES n, order, by, note, st, since, chain, um, list, known, due, tx,
          strangers, view, run, late, floor, crashes, copy
tryVars  == <<n, order, by, note, st, since>>
listVars == <<list, known, due, tx>>
vars == <<tryVars, chain, um, listVars, strangers, view, run, late, floor, crashes, copy>>

T == 1..Tries
Wanted == CASE Want = "once" -> <<1>> [] Want = "twice" -> <<2>> [] OTHER -> <<1, 1>>
Orders == 1..Len(Wanted)
Last == 99                       \* "known, and equal to the real last slot"
Open == {"open", "pending"}
ByNotes == Kind \in {"withdraw", "home"}

LandedBy(h) == {chain[k][2] : k \in {x \in 1..h : chain[x][1] = "land"}}
EndedBy(h)  == {chain[k][2] : k \in {x \in 1..h : chain[x][1] = "end"}}
Now     == Len(chain)
Landed  == LandedBy(Now)
Ended   == EndedBy(Now)
At(j)   == CHOOSE k \in 1..Now : chain[k] = <<"land", j>>
UsedBy(h) == {note[j] : j \in LandedBy(h)} \ {0}

(* What Umbra's own list says on this computer. *)
Held(i) == /\ i \in um /\ i \notin copy.unmarked
           /\ \/ st[i] = "proving"
              \/ st[i] = "sent" /\ i \notin (Landed \cup Ended) /\ note[i] \notin UsedBy(Now)
LetGo(i) == i \in um /\ ~Held(i)

Nothing == [i \in T |-> 0]
Init == /\ n = 0 /\ order = Nothing /\ by = [i \in T |-> "-"] /\ note = Nothing
        /\ st = [i \in T |-> "none"] /\ since = Nothing /\ chain = <<>> /\ um = {}
        /\ list = [i \in T |-> "none"] /\ known = {} /\ due = Nothing /\ tx = Nothing
        /\ strangers = {} /\ view = "locked" /\ run = {} /\ late = {} /\ floor = 0 /\ crashes = 0
        /\ copy = [list |-> [i \in T |-> "none"], known |-> {}, due |-> Nothing, tx |-> Nothing,
                   um |-> {}, used |-> 0, prev |-> <<>>, unmarked |-> {}]

(* With a power cut in play, remember the list as it was before this write. *)
Remember == copy' = IF Power = "list" THEN [copy EXCEPT !.prev = listVars] ELSE copy
Reads == floor..Now              \* history older than the opening doesn't count

(* ---------------- the room --------------------------------------------- *)
(* Read our list and Umbra's, and only then the slot. *)
Unknown == IF Fault = "Strangers" THEN {}
           ELSE {i \in T : list[i] = "none" /\ Held(i) /\ i \notin run}
OpenRoom == /\ view = "locked" /\ view' = "opened"
            /\ floor' = IF Fault = "OldHistory" THEN 0 ELSE Now
            /\ strangers' = Unknown
            /\ UNCHANGED <<tryVars, chain, um, listVars, run, late, crashes, copy>>

Stop(S) == [i \in T |-> IF i \in S /\ st[i] \in {"pressed", "written", "proving"}
                          THEN "dropped" ELSE st[i]]
Lose(S) == IF Keeps THEN um ELSE um \ {i \in S : st[i] = "proving"}

Crash == /\ view # "locked" /\ crashes < Crashes /\ crashes' = crashes + 1
         /\ view' = "locked" /\ st' = Stop(run) /\ um' = Lose(run) /\ run' = {}
         /\ UNCHANGED <<n, order, by, note, since, chain, listVars, strangers, late, floor, copy>>
(* Another tab takes the room. The old page is still being torn down. *)
Takeover == /\ view # "locked" /\ crashes < Crashes /\ crashes' = crashes + 1
            /\ view' = "locked" /\ late' = late \cup run /\ run' = {}
            /\ UNCHANGED <<tryVars, chain, um, listVars, strangers, floor, copy>>
(* The app stops waiting. The request may still leave, and may still be answered. *)
StopWaiting(i) == /\ view = "ready" /\ i \in run /\ st[i] \in {"proving", "sent"}
                  /\ run' = run \ {i} /\ late' = late \cup {i}
                  /\ UNCHANGED <<tryVars, chain, um, listVars, strangers, view, floor, crashes, copy>>
LateStops == /\ late # {} /\ st' = Stop(late) /\ um' = Lose(late) /\ late' = {}
             /\ UNCHANGED <<n, order, by, note, since, chain, listVars, strangers, view, run,
                            floor, crashes, copy>>

(* The power fails. The last write is gone: ours, or Umbra's "this one is sent". *)
PowerCut ==
  /\ Power # "none" /\ view # "locked" /\ crashes < Crashes /\ crashes' = crashes + 1
  /\ view' = "locked" /\ st' = Stop(run \cup late) /\ um' = Lose(run \cup late)
  /\ run' = {} /\ late' = {}
  /\ \/ /\ Power = "list" /\ copy.prev # <<>>
        /\ list' = copy.prev[1] /\ known' = copy.prev[2] /\ due' = copy.prev[3]
        /\ tx' = copy.prev[4] /\ copy' = [copy EXCEPT !.prev = <<>>]
     \/ /\ Power = "umbra" /\ UNCHANGED listVars
        /\ copy' = [copy EXCEPT !.unmarked = {i \in run \cup late : st[i] = "sent"}]
  /\ UNCHANGED <<n, order, by, note, since, chain, strangers, floor>>

(* ---------------- one payment ------------------------------------------ *)
(* What the user sees before pressing: the list, and unknown payments out. *)
Paid == {i \in T : list[i] = "paid"}
Seen(o, h) == Cardinality((IF Fault = "Silent" THEN {} ELSE {j \in LandedBy(h) : order[j] = o})
                            \cup {tx[i] : i \in {x \in Paid : order[x] = o}})
SameOpen(o) == {i \in T : list[i] \in Open /\ order[i] = o}
FreeNotes(h, c) ==
  IF Kind = "deposit" THEN {0}
  ELSE Notes \ (UsedBy(h) \cup {note[j] : j \in {x \in T : by[x] = c /\ Held(x)}})

Press(o) ==
  /\ view = "ready" /\ n < Tries
  /\ (run = {} \/ Fault = "DoubleClick")
  /\ (Kind = "home" \/ (strangers = {} /\ (SameOpen(o) = {} \/ Fault = "Twin")))
  /\ \E h \in Reads : Seen(o, h) < Wanted[o]
  /\ n' = n + 1 /\ order' = [order EXCEPT ![n+1] = o] /\ by' = [by EXCEPT ![n+1] = "A"]
  /\ st' = [st EXCEPT ![n+1] = "pressed"]
  /\ since' = [since EXCEPT ![n+1] = IF Kind = "send" THEN 0 ELSE Now]
  /\ run' = run \cup {n+1}
  /\ UNCHANGED <<note, chain, um, listVars, strangers, view, late, floor, crashes, copy>>

(* The write is done, or there is no payment. *)
Save(i) == /\ i \in run /\ st[i] = "pressed"
           /\ st' = [st EXCEPT ![i] = "written"]
           /\ IF Fault = "Unwritten" THEN UNCHANGED <<list, due>>
              ELSE /\ list' = [list EXCEPT ![i] = "open"]
                   /\ due' = [due EXCEPT ![i] = IF LandBy = "before" THEN Last ELSE 0]
           /\ UNCHANGED <<n, order, by, note, since, chain, um, known, tx, strangers, view, run,
                          late, floor, crashes>> /\ Remember

Pay(i) == /\ i \in run /\ st[i] = "written"
          /\ \/ \E h \in Reads : \E m \in FreeNotes(h, "A") :
                  /\ note' = [note EXCEPT ![i] = m]
                  /\ st' = [st EXCEPT ![i] = "proving"] /\ um' = um \cup {i}
             \/ st' = [st EXCEPT ![i] = "refused"] /\ UNCHANGED <<note, um>>
          /\ UNCHANGED <<n, order, by, since, chain, listVars, strangers, view, run, late, floor,
                         crashes, copy>>
Send(i) == /\ i \in run \cup late /\ st[i] = "proving"
           /\ i \notin Ended /\ note[i] \notin UsedBy(Now)
           /\ st' = [st EXCEPT ![i] = "sent"]
           /\ UNCHANGED <<n, order, by, note, since, chain, um, listVars, strangers, view, run, late,
                          floor, crashes, copy>>
Refuse(i) == /\ i \in run \cup late /\ st[i] = "proving"
             /\ st' = [st EXCEPT ![i] = "refused"] /\ um' = um \ {i}
             /\ UNCHANGED <<n, order, by, note, since, chain, listVars, strangers, view, run, late,
                            floor, crashes, copy>>

(* An answer only changes an entry that is still open, and never counts a landing
   that counts for another one. No answer is the second case. *)
Claimed(i) == {tx[k] : k \in {x \in T \ {i} : list[x] = "paid"}}
Close(i, s, t) == IF list[i] \in Open
                    THEN list' = [list EXCEPT ![i] = s] /\ tx' = [tx EXCEPT ![i] = t]
                    ELSE UNCHANGED <<list, tx>>
Answer(i) ==
  /\ \/ i \in run
     \/ i \in late /\ view = "ready" /\ run = {}
  /\ run' = run \ {i} /\ late' = late \ {i}
  /\ \/ /\ st[i] = "refused" /\ Close(i, "gone", 0) /\ UNCHANGED due
        /\ floor' = IF Fault = "OldHistory" THEN floor ELSE Now
     \/ /\ st[i] = "sent" /\ UNCHANGED floor
        /\ \/ Close(i, "pending", 0)
              /\ due' = IF list[i] \in Open /\ LandBy # "never" THEN [due EXCEPT ![i] = Last] ELSE due
           \/ UNCHANGED <<list, tx, due>>
           \/ i \in Landed /\ (i \notin Claimed(i) \/ Fault = "LateTwice")
              /\ Close(i, "paid", i) /\ UNCHANGED due
  /\ UNCHANGED <<tryVars, chain, um, known, strangers, view, crashes>>
  /\ IF <<list, tx, due>>' = <<list, tx, due>> THEN UNCHANGED copy ELSE Remember

(* ---------------- reading history and settling the list ---------------- *)
Found(i, h) ==
  CASE Kind = "send" -> {i} \cap LandedBy(h)
    [] ByNotes       -> {j \in LandedBy(h) : /\ i \in known /\ note[j] = note[i]
                                            /\ (order[j] = order[i] \/ Fault = "NotesOnly")}
    [] OTHER         -> {j \in LandedBy(h) : /\ LetGo(i) \/ i \in (EndedBy(h) \cup LandedBy(h))
                                            /\ At(j) > since[i] /\ order[j] = order[i]
                                            /\ j \notin Claimed(i)}
Lookalike(i, h) == /\ ByNotes
                   /\ \E j \in LandedBy(h) \ Found(i, h) :
                        At(j) > since[i] /\ order[j] = order[i] /\ j \notin Claimed(i)
(* Letting go counts after a wait that covers the last landing slot, and only
   for kinds with a known longest time. *)
DueNow(i) == IF due[i] # 0 \/ ~LetGo(i) THEN due[i]
             ELSE IF ~ByNotes THEN Last
             ELSE IF Fault = "LetGo" THEN Now + 1 ELSE 0
UsedElsewhere(i, h) == /\ i \in known /\ note[i] # 0
                       /\ \E j \in LandedBy(h) \ {i} : note[j] = note[i]
Covered(i, h) ==
  \/ UsedElsewhere(i, h)
  \/ DueNow(i) = Last /\ i \in EndedBy(h)
  \/ DueNow(i) \in 1..(Last - 1) /\ h >= DueNow(i) - 1
  \/ Fault = "Clock" /\ DueNow(i) = Last /\ i \in (Ended \cup Landed)
  \/ Fault = "Freed" /\ LetGo(i)
  \/ Fault = "Absent" /\ i \notin um /\ i \notin run
  \/ Fault = "Early" /\ st[i] = "sent"
(* Two tries on one note: one landing counts for one entry, the other can't arrive. *)
Taken(i, h) == /\ ByNotes /\ Fault # "BothPaid"
               /\ \A j \in Found(i, h) : \/ j \in Claimed(i)
                                         \/ \E k \in 1..(i-1) : list[k] \in Open /\ j \in Found(k, h)
Judge(i, h) ==
  IF Fault = "Forgets" /\ list[i] = "paid" /\ tx[i] \in LandedBy(h) THEN "gone"
  ELSE IF list[i] \notin Open THEN list[i]
  ELSE IF Found(i, h) # {} THEN (IF Taken(i, h) THEN "not paid" ELSE "paid")
  ELSE IF Lookalike(i, h) THEN list[i]
  ELSE IF Covered(i, h) THEN "not paid" ELSE list[i]
(* At any moment, also while a payment waits for its answer. The app is stricter. *)
SettleAt(h) ==
  /\ view \in {"opened", "ready"} /\ h \in Reads
  /\ list' = [i \in T |-> Judge(i, h)]
  /\ strangers' = Unknown
  /\ ((strangers # {} /\ Unknown = {} /\ Fault # "GateEarly") => h = Now)
  /\ tx' = [i \in T |-> IF list[i] \in Open /\ list'[i] = "paid"
                          THEN CHOOSE j \in Found(i, h) : TRUE ELSE tx[i]]
  /\ due' = [i \in T |-> IF list[i] \in Open /\ list'[i] \in Open THEN DueNow(i) ELSE due[i]]
  /\ known' = known \cup {i \in um : list'[i] \in Open}
  /\ view' = "ready" /\ floor' = IF Fault = "OldHistory" THEN floor ELSE h
  /\ <<listVars, strangers, view, floor>>' # <<listVars, strangers, view, floor>>
  /\ UNCHANGED <<tryVars, chain, um, run, late, crashes>>
  /\ IF listVars' = listVars THEN UNCHANGED copy ELSE Remember
Settle == \E h \in Reads : SettleAt(h)

(* ---------------- the network ------------------------------------------ *)
Land(i) == /\ st[i] = "sent" /\ i \notin (Landed \cup Ended) /\ note[i] \notin UsedBy(Now)
           /\ chain' = Append(chain, <<"land", i>>)
           /\ UNCHANGED <<tryVars, um, listVars, strangers, view, run, late, floor, crashes, copy>>
(* The last slot in which this try can be sent or land has passed. *)
End(i) == /\ i <= n /\ i \notin (Landed \cup Ended)
          /\ \/ st[i] = "sent"
             \/ st[i] \in {"refused", "dropped"} \/ (LandBy = "before" /\ st[i] \in {"written", "proving"})
          /\ chain' = Append(chain, <<"end", i>>)
          /\ UNCHANGED <<tryVars, um, listVars, strangers, view, run, late, floor, crashes, copy>>

(* ---------------- a second computer without our list ------------------- *)
OtherPays(o) ==
  /\ Other # "none" /\ n < Tries
  /\ (Other = "after" => /\ view = "locked" /\ late = {}
                         /\ \A i \in T : st[i] = "sent" => i \in Landed \cup Ended)
  /\ Cardinality({j \in Landed : order[j] = o}) < Wanted[o]
  /\ {i \in T : by[i] = "B" /\ st[i] = "sent" /\ i \notin Landed \cup Ended} = {}
  /\ \E m \in FreeNotes(Now, "B") :
       /\ n' = n + 1 /\ order' = [order EXCEPT ![n+1] = o] /\ by' = [by EXCEPT ![n+1] = "B"]
       /\ note' = [note EXCEPT ![n+1] = m] /\ st' = [st EXCEPT ![n+1] = "sent"] /\ UNCHANGED since
       /\ chain' = IF Other = "after" THEN Append(chain, <<"land", n+1>>) ELSE chain
  /\ UNCHANGED <<um, listVars, strangers, view, run, late, floor, crashes, copy>>

(* ---------------- an older copy comes back ----------------------------- *)
TakeCopy == /\ Copy # "none" /\ copy.used = 0 /\ view = "ready"
            /\ copy' = [copy EXCEPT !.list = list, !.known = known, !.due = due, !.tx = tx,
                                    !.um = um, !.used = 1]
            /\ UNCHANGED <<tryVars, chain, um, listVars, strangers, view, run, late, floor, crashes>>
PutBack == /\ Copy # "none" /\ copy.used # 2 /\ view = "locked" /\ late = {} /\ n > 0
           /\ list' = copy.list /\ known' = copy.known /\ due' = copy.due /\ tx' = copy.tx
           /\ um' = IF Copy = "all" THEN copy.um ELSE um
           /\ copy' = [copy EXCEPT !.used = 2]
           /\ UNCHANGED <<tryVars, chain, strangers, view, run, late, floor, crashes>>

Next == \/ OpenRoom \/ Crash \/ Takeover \/ LateStops \/ PowerCut \/ Settle \/ TakeCopy \/ PutBack
        \/ \E o \in Orders : Press(o) \/ OtherPays(o)
        \/ \E i \in T : Save(i) \/ Pay(i) \/ Send(i) \/ Refuse(i) \/ Answer(i) \/ StopWaiting(i)
                          \/ Land(i) \/ End(i)
Spec == Init /\ [][Next]_vars

(* ---------------- what must always be true ----------------------------- *)
(* The user's own wallet may get it twice, after a warning and a yes. *)
NobodyPaidTwice == Kind = "home" \/
                   \A o \in Orders : Cardinality({i \in Landed : order[i] = o}) <= Wanted[o]
WrittenBeforeSent == \A i \in T : (by[i] = "A" /\ st[i] \in {"proving", "sent"}) =>
                                    (list[i] # "none" \/ copy.used = 2 \/ Power = "list")
PaidIsTrue == \A i \in Paid : tx[i] \in Landed /\ order[tx[i]] = order[i]
(* "Not paid" may only be wrong about which of two equal tries on one note landed. *)
NotPaidIsTrue == \A i \in T : (list[i] = "not paid" /\ i \in Landed) =>
                   \E k \in T \ {i} : tx[k] = i /\ note[k] = note[i] /\ order[k] = order[i]
CountedOnce == \A i, k \in T : (i # k /\ tx[i] # 0) => tx[i] # tx[k]
OneAtATime == Cardinality(run) <= 1
(* Reachable, so this has to fail: a pass above means something. *)
NoSecondTry == ~\E i, j \in T : /\ list[i] = "not paid" /\ st[i] = "sent" /\ by[j] = "A"
                                /\ j > i /\ j \in Landed
=============================================================================
