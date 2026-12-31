// The Dock5 mark. The master files are in design/logo/kit.
export default function Mark({ size = '' }) {
  return (
    <svg className={`logo ${size}`} viewBox="32 32 192 192" fill="currentColor" aria-hidden="true">
      <path d="M32,32H128A96,96 0 0,1 128,224H32V184H138A34,34 0 0,0 138,116H116V96H168V68H88V144H138A6,6 0 0,1 138,156H32Z" />
    </svg>
  );
}
