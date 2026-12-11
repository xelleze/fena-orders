import { Combobox as BaseCombobox, type ComboboxRootProps } from "@base-ui/react/combobox";
import { createContext, use, type ReactNode, type RefObject } from "react";

export const Combobox = BaseCombobox;
export type { ComboboxRootProps };

const BaseUiPortalContainerContext = createContext<RefObject<HTMLElement | null> | undefined>(
    undefined,
);

export function BaseUiPortalContainerProvider(props: {
    containerRef: RefObject<HTMLElement | null>;
    children: ReactNode;
}) {
    return (
        <BaseUiPortalContainerContext value={props.containerRef}>
            {props.children}
        </BaseUiPortalContainerContext>
    );
}

export function useBaseUiPortalContainer() {
    return use(BaseUiPortalContainerContext);
}
