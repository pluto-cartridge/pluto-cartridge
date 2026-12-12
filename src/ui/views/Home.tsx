/** Supported create page: two-pane workspace in popup, clean single-pane detail in side panel. */
import { CartridgeDetail } from './CartridgeDetail';
import { type ScreenProps } from './parts';
import { WorkspaceShell } from './WorkspaceShell';

export function Home({ state, ctl }: ScreenProps) {
	return (
		<WorkspaceShell state={state} ctl={ctl}>
			<CartridgeDetail state={state} ctl={ctl} />
		</WorkspaceShell>
	);
}
