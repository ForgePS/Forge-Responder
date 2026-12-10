import PpeWorkspace from "../components/ppe/PpeWorkspace.jsx";

/** PPE & Gear (NFPA 1850): turnout gear and other PPE, service providers, work orders and billing. */
export default function PpePage({ permissions, isCreator, personnel }) {
  return <PpeWorkspace variant="gear" permissions={permissions} isCreator={isCreator} personnel={personnel} />;
}
