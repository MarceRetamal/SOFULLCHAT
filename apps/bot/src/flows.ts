import { FlowRegistry } from "@sofullchat/flow-runtime";
import defs from "./flows.generated.json";

/** Flujos compilados desde /flows en el build; se validan otra vez al cargar el Worker. */
export const flows = new FlowRegistry(defs);
