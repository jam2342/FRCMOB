import Std

namespace EdgeCache

-- Model the GET/HEAD decision after parsing headers and classifying the URL.
-- "eligible" allows a route to opt in. It does not require storage.
structure Response where
  enabled : Bool
  credential : Bool
  listed : Bool
  ok : Bool
  setsCookie : Bool
  forbidsStorage : Bool

def eligible (r : Response) : Bool :=
  r.enabled && !r.credential && r.listed && r.ok && !r.setsCookie && !r.forbidsStorage

-- A private response streams immediately. Public JSON can retain a prefix
-- for an ETag. Once over the limit the remaining chunks stream directly.
inductive Phase where
  | privateStream
  | buffering (bytes : Nat)
  | publicStream
  deriving DecidableEq

def start (r : Response) (bufferJSON : Bool) : Phase :=
  if eligible r then
    if bufferJSON then .buffering 0 else .publicStream
  else .privateStream

def receive (limit : Nat) (p : Phase) (chunk : Nat) : Phase :=
  match p with
  | .buffering n => if n + chunk ≤ limit then .buffering (n + chunk) else .publicStream
  | other => other

theorem private_stays_private (r : Response) (bufferJSON : Bool)
    (limit : Nat) (chunks : List Nat)
    (deny : r.credential ∨ ¬r.listed ∨ ¬r.ok ∨ r.setsCookie ∨ r.forbidsStorage ∨ ¬r.enabled) :
    chunks.foldl (receive limit) (start r bufferJSON) = .privateStream := by
  have closed : eligible r = false := by
    cases r
    simp [eligible] at *
    grind
  simp [start, closed]
  induction chunks with
  | nil => rfl
  | cons head tail ih => exact ih

def retained : Phase → Nat
  | .buffering n => n
  | _ => 0

theorem retained_bound (limit : Nat) (chunks : List Nat) (p : Phase)
    (initial : retained p ≤ limit) :
    retained (chunks.foldl (receive limit) p) ≤ limit := by
  induction chunks generalizing p with
  | nil => exact initial
  | cons head tail ih =>
    apply ih (receive limit p head)
    cases p with
    | buffering n =>
      simp only [receive]
      split <;> simp_all [retained]
    | _ => exact initial

end EdgeCache
