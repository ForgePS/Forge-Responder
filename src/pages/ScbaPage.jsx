import PpeWorkspace from "../components/ppe/PpeWorkspace.jsx";

/** SCBA (NFPA 1850): packs, cylinders and facepieces, flow and hydrostatic tests, fit tests and seats. */
export default function ScbaPage({ permissions, isCreator, personnel }) {
  return <PpeWorkspace variant="scba" permissions={permissions} isCreator={isCreator} personnel={personnel} />;
}
