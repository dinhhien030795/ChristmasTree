import { useEffect, useRef, useState } from 'react';
import { Experience } from './core/Experience';
import { ExperienceUI } from './ui/ExperienceUI';

export default function App() {
  const container = useRef<HTMLDivElement>(null);
  const [exp, setExp] = useState<Experience | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    if (!container.current) return;
    let instance: Experience | null = null;
    try {
      instance = new Experience(container.current);
      setExp(instance);
      (window as unknown as { __xmas: Experience }).__xmas = instance; // handy for debugging / automated tests
    } catch (e) {
      console.error(e);
      setFatal('Your browser could not start WebGL, which this experience needs. Try an up-to-date Chrome, Edge or Safari.');
    }
    return () => {
      instance?.dispose();
      setExp(null);
    };
  }, []);

  return (
    <>
      <div className="scene-host" ref={container} />
      {exp && <ExperienceUI exp={exp} />}
      {fatal && <div className="fatal">{fatal}</div>}
    </>
  );
}
