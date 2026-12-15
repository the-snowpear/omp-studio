import { CompletionList } from "./CompletionList";
import { SLASH_GROUP_KEY, SLASH_GROUP_LABEL, type SlashGroup, type StudioSlashCommand } from "./commands";
import { useI18n } from "../i18n";
import { LuxRise } from "../lux/LuxRise";

export function CommandMenu({
  query,
  items,
  activeIndex,
  keyboardActive,
  onSelect,
  onHover,
}: {
  query: string;
  items: readonly StudioSlashCommand[];
  activeIndex: number;
  keyboardActive: boolean;
  onSelect: (item: StudioSlashCommand) => void;
  onHover: (index: number) => void;
}) {
  const { t } = useI18n();
  let lastGroup: SlashGroup | undefined;
  return (
    <div className="cm-mention cm-command">
      <LuxRise tone="commands" />
      <div className="cm-mention-head">
        <span>{t("composer.slashCommands")}</span>
        {query ? <span className="muted tiny">{query}</span> : null}
      </div>
      <CompletionList label={t("composer.slashCommands")} search={query} keyboardIndex={keyboardActive ? activeIndex : undefined}>
        {items.length === 0 ? (
          <div className="cm-mention-empty muted small">{t("composer.noMatchingCommands")}</div>
        ) : (
          items.map((item, index) => {
            const showGroup = item.group !== lastGroup;
            lastGroup = item.group;
            const hint = item.hint ?? (item.allowArgs ? t("composer.paramPlaceholder") : undefined);
            const descKey = `composer.slashDesc.${item.name}`;
            const localizedDesc = t(descKey);
            const desc = localizedDesc !== descKey ? localizedDesc : item.description;
            return (
              <div key={item.invokeId ?? item.name}>
                {showGroup ? <div className="cm-mention-group">{t(SLASH_GROUP_KEY[item.group] ?? SLASH_GROUP_LABEL[item.group])}</div> : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === activeIndex}
                  aria-disabled={item.availability === "disabled"}
                  className={`cm-mention-item cm-command-item${index === activeIndex ? " active" : ""}${item.availability === "disabled" ? " is-disabled" : ""}`}
                  onMouseMove={() => { if (index !== activeIndex) onHover(index); }}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    if (item.availability !== "disabled") onSelect(item);
                  }}
                >
                  <span className="cm-command-id">/{item.name}</span>
                  {hint ? <span className="cm-command-hint">{hint}</span> : null}
                  <span className="cm-mention-detail">{item.disabledReason ?? desc}</span>
                </button>
              </div>
            );
          })
        )}
      </CompletionList>
    </div>
  );
}
