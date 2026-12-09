// The core can't import the protocol's wire contracts, so it reads what Novadeck says of the
// tunnel from its data-only entry: the same words as the server's command.
export {
  forgetDescription,
  pairingWarning,
  promiseText,
  relayHost,
  takeOverDescription,
} from "@novadeck/protocol/tunnel-words"
