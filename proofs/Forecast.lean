import Std

namespace Forecast

-- ahead compares RP/game, points/game, the tie draw and finally the roster
-- index. Given a sorted permutation, counting its strict predecessors
-- gives the same one-based rank without sorting.
theorem rank_by_count {α : Type} (ahead : α → Bool)
    (teams front back : List α) (target : α)
    (order : teams.Perm (front ++ target :: back))
    (better : ∀ x ∈ front, ahead x = true)
    (rest : ∀ x ∈ target :: back, ¬ahead x = true) :
    (teams.filter ahead).length + 1 = front.length + 1 := by
  rw [(List.Perm.filter ahead order).length_eq, List.filter_append,
      List.filter_eq_self.mpr better, List.filter_eq_nil_iff.mpr rest, List.append_nil]

-- One qualification, in integer RP. Apply once per affected match.
theorem change_winner (previous bonus oldWin newWin : Int) :
    previous + (3 * oldWin + bonus) + (3 * newWin - 3 * oldWin)
    = previous + (3 * newWin + bonus) := by
  omega

theorem opposite_side (oldWin newWin : Int) :
    3 * (1 - newWin) - 3 * (1 - oldWin) = -(3 * newWin - 3 * oldWin) := by
  omega

-- A trial has n independent opponent comparisons. On the all-false
-- input, any exact algorithm must inspect all n. The premise includes
-- adaptive algorithms: matching every answer on this execution path
-- must leave the reported rank unchanged.
theorem must_inspect_all (n : Nat) (inspected : List Nat)
    (exact : ∀ answers : Nat → Bool,
      (∀ i ∈ inspected, answers i = false) →
      ((List.range n).filter answers).length + 1 = 1) :
    ∀ i < n, i ∈ inspected := by
  intro i hi
  apply Classical.byContradiction
  intro skipped
  let answers := fun j : Nat => decide (j = i)
  have same : ∀ j ∈ inspected, answers j = false := by
    intro j hj
    have different : j ≠ i := by
      intro h
      exact skipped (h ▸ hj)
    simp [answers, different]
  have member : i ∈ (List.range n).filter answers :=
    List.mem_filter.mpr ⟨List.mem_range.mpr hi, by simp [answers]⟩
  have positive := List.length_pos_iff.mpr (List.ne_nil_of_mem member)
  have h := exact answers same
  omega

-- The scan visits one roster row per team and trial (including self).
-- The lower bound applies independently per trial in the query model.
theorem scan_cost (runs opponents : Nat) (nonempty : 0 < opponents) :
    runs * (opponents + 1) ≤ 2 * (runs * opponents) := by
  rw [Nat.mul_add, Nat.mul_one]
  have h := Nat.le_mul_of_pos_right runs nonempty
  omega

-- For a team forcing its own wins, nobody gains more RP per game
-- than it does when all play the same number of matches. The second
-- component of the key (points, tie draw, roster index) is fixed.
def ahead (own other : Int) (winsTie : Bool) : Bool :=
  decide (own < other) || (decide (own = other) && winsTie)

theorem no_new_predecessors (own other ownGain otherGain : Int) (tie : Bool)
    (gain : otherGain ≤ ownGain)
    (after : ahead (own + ownGain) (other + otherGain) tie = true) :
    ahead own other tie = true := by
  cases tie <;> simp [ahead] at * <;> omega

theorem rank_cannot_worsen {α : Type} (field : List α) (before after : α → Bool)
    (subset : ∀ x, after x = true → before x = true) :
    (field.filter after).length + 1 ≤ (field.filter before).length + 1 := by
  induction field with
  | nil => simp
  | cons x xs ih =>
    have := subset x
    cases h : after x <;> cases k : before x <;> simp [h, k] at * <;> omega

-- Executable specification for the two-match certificate. All six
-- teams have equal denominators. Team i starts with i tiebreak points.
def twoMatchRanks (first second : Bool) : List Nat :=
  let teams := List.range 6
  let score := fun i : Nat =>
    (if decide (i < 3) == first then (3 : Int) else 0) +
    (if [0, 3, 4].contains i == second then (3 : Int) else 0)
  teams.map fun i =>
    (teams.filter fun j => ahead (score i) (score j) (decide (i < j))).length + 1

-- Expected rank has two equivalent numerators. Direct evaluation counts
-- each bin with its rank. The API check sums the sizes of the remaining tails.
def weighted (start : Nat) : List Nat → Nat
  | [] => 0
  | n :: ns => start * n + weighted (start + 1) ns

def tailSum : List Nat → Nat
  | [] => 0
  | n :: ns => n + ns.sum + tailSum ns

theorem weighted_shift (counts : List Nat) (start : Nat) :
    weighted (start + 1) counts = weighted start counts + counts.sum := by
  induction counts generalizing start with
  | nil => simp [weighted]
  | cons n ns ih =>
    simp only [weighted, List.sum_cons, ih (start + 1), Nat.add_mul, Nat.one_mul]
    omega

theorem mean_numerator (counts : List Nat) :
    weighted 1 counts = tailSum counts := by
  induction counts with
  | nil => rfl
  | cons n ns ih =>
    rw [weighted, weighted_shift ns 1, ih, tailSum, Nat.one_mul]
    omega

end Forecast
