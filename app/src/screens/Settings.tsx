import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Page, Section, Segments } from "../ui";
import { Connection } from "./Connection";

/** Placeholder of the settings task. */
export function Settings() {
  const { theme, language } = useSession((s) => s.preferences);
  const { setTheme, setLanguage } = useActions();
  return (
    <Page id="settings">
      <Section title={tr("Appearance")}>
        <Segments
          id="theme"
          label={tr("Appearance")}
          options={[
            { value: "system", label: tr("System") },
            { value: "light", label: tr("Light") },
            { value: "dark", label: tr("Dark") },
          ]}
          value={theme}
          onChange={setTheme}
        />
      </Section>
      <Section title={tr("Language")}>
        <Segments
          id="language"
          label={tr("Language")}
          options={[
            { value: "default", label: tr("Daemon default") },
            { value: "en", label: "English" },
            { value: "zh-CN", label: "简体中文" },
          ]}
          value={language}
          onChange={setLanguage}
        />
      </Section>
      <Connection />
    </Page>
  );
}
