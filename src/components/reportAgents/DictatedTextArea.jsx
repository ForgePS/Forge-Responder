import { TextArea } from "../neris/NerisControls.jsx";
import DictationButton, { joinDictation } from "../voice/DictationButton.jsx";
import "../../styles/reportAgents.css";

/** A report text box with a Dictate button under it. Spoken phrases are added at the end. */
export default function DictatedTextArea({ value, onChange, disabled, rows, placeholder }) {
  return (
    <>
      <TextArea value={value} onChange={onChange} disabled={disabled} rows={rows} placeholder={placeholder} />
      <div className="ra-dictate-row">
        <DictationButton disabled={disabled} onText={(chunk) => onChange(joinDictation(value || "", chunk))} />
      </div>
    </>
  );
}
