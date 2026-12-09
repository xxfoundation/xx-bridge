import { UnknownAction, configureStore } from '@reduxjs/toolkit'
import { emptyState, slice } from './reducers'
import { BridgeTx, RootState } from './types'

// Combine all reducers into a single reducer function
const rootReducer = (state: RootState | undefined, action: UnknownAction) =>
  slice.reducer(state, action)

// A transfer past its first step with no amount or recipient can't be shown
// or resumed, and restoring one blanked the page. Treat it as no transfer:
// reset only its tx, as resetTxDetails does, so a saved hash or nonce stays.
const isUnusable = (entry: BridgeTx | undefined) =>
  !!entry?.tx &&
  entry.tx.status?.step > 0 &&
  (!entry.tx.amount || !entry.tx.destinationAddress)

const repairTransfers = (state: RootState): RootState => {
  if (!state?.transactions) return state
  if (!Object.values(state.transactions).some(isUnusable)) return state
  const transactions = Object.fromEntries(
    Object.entries(state.transactions).map(([key, entry]) => {
      if (!isUnusable(entry)) return [key, entry]
      console.warn('[STORAGE] Resetting a saved transfer with no amount', key)
      return [key, { ...entry, tx: emptyState.tx }]
    })
  )
  return { ...state, transactions }
}

// Load string from localStarage and convert into an Object
const loadFromLocalStorage = () => {
  try {
    const serialisedState = localStorage.getItem('persistentState')
    if (serialisedState === null) return undefined
    const loaded = JSON.parse(serialisedState)
    console.log('[STORAGE] Loading state from localStorage', loaded)
    const repaired = repairTransfers(loaded)
    // Save the repair now, not at the next change
    if (repaired !== loaded) {
      localStorage.setItem('persistentState', JSON.stringify(repaired))
    }
    return repaired
  } catch (e) {
    console.warn(e)
    return undefined
  }
}

// Store the state to localStorage
const saveToLocalStorage = (state: RootState) => {
  try {
    console.log('[STORAGE] Saving state to localStorage', state)
    const serialisedState = JSON.stringify(state)
    localStorage.setItem('persistentState', serialisedState)
  } catch (e) {
    console.warn(e)
  }
}

/* -------------------------------------------------------------------------- */
/*                          Middleware configuration                          */
/* -------------------------------------------------------------------------- */
const logger = (store: any) => (next: any) => (action: any) => {
  console.log('[LOG] dispatching', action)
  const result = next(action)
  console.log('[LOG] next state', store.getState())
  return result
}

const crashReporter = (store: any) => (next: any) => (action: any) => {
  try {
    return next(action)
  } catch (err) {
    console.error('Caught an exception!', err)
    console.error('Error caught:', err, {
      action,
      state: store.getState()
    })
    throw err
  }
}
/* ------------------------------------ - ----------------------------------- */

// Configure the store with reducers and preloadedState from localStorage
const store = configureStore({
  reducer: rootReducer,
  preloadedState: loadFromLocalStorage(),
  middleware: getDefaultMiddleware =>
    getDefaultMiddleware().concat(logger, crashReporter)
})

store.subscribe(() => saveToLocalStorage(store.getState()))

export default store
