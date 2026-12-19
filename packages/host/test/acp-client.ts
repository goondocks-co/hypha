// What the tests start for a turn with the stand-in agent: the host's own client for a turn (acp-turn.ts),
// told of the stand-in's rows as well as the real ones.
import { acpTurn } from "../src/acp-turn";
import { STANDINS } from "./acp-standin";

process.exit(await acpTurn(process.argv.slice(2), STANDINS));
