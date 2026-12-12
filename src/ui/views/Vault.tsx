/** State 7: the local vault workspace (left vault list + right detail preview in popup, full list in side panel). */
import { CartridgeDetail } from './CartridgeDetail';
import { type ScreenProps } from './parts';
import { WorkspaceShell } from './WorkspaceShell';

export function Vault({ state, ctl }: ScreenProps) {
	return (
		<WorkspaceShell state={state} ctl={ctl}>
			<CartridgeDetail state={state} ctl={ctl} />
		</WorkspaceShell>
	);
}
