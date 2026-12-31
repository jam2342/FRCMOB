import Std

namespace QueueOrder

-- Offline edits get "one more than every row still queued" (ScoutingApp/src/utils/offlineQueue.ts).
-- The list holds the queued sequence numbers in the order the edits were submitted.
def next (queue : List Nat) : Nat := queue.foldr max 0 + 1

inductive Op where
  | save                          -- a new edit
  | deliver (keep : Nat → Bool)   -- any set of rows leaves the queue
  | retry                         -- a row is written back with its own number

def step (queue : List Nat) : Op → List Nat
  | .save => queue ++ [next queue]
  | .deliver keep => queue.filter keep
  | .retry => queue

theorem below_next (queue : List Nat) : ∀ n ∈ queue, n < next queue := by
  induction queue with
  | nil => simp
  | cons head tail ih =>
    intro n member
    simp only [next, List.foldr_cons, List.mem_cons] at *
    rcases member with rfl | member
    · omega
    · have := ih n member
      omega

-- Strictly increasing, so sorting by number always gives back submission order,
-- even though a number can be used again once its row is gone.
theorem submission_order (ops : List Op) (queue : List Nat) (start : queue.Pairwise (· < ·)) :
    (ops.foldl step queue).Pairwise (· < ·) := by
  induction ops generalizing queue with
  | nil => exact start
  | cons op rest ih =>
    apply ih (step queue op)
    cases op with
    | save =>
      simp only [step, List.pairwise_append]
      exact ⟨start, by simp, fun a member b last => by
        simp only [List.mem_singleton] at last
        subst last
        exact below_next queue a member⟩
    | deliver keep => exact start.filter keep
    | retry => exact start

end QueueOrder
