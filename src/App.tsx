import FlagsStrip from './ui/FlagsStrip.tsx';
import EditorPanel from './ui/EditorPanel.tsx';
import ResultsPanel from './ui/ResultsPanel.tsx';

export default function App() {
  return (
    <div className="flex h-screen flex-col bg-slate-100 text-slate-900">
      <header className="border-b border-slate-300 bg-white px-4 py-3">
        <h1 className="text-lg font-semibold">Progression Forge</h1>
      </header>
      <FlagsStrip />
      <main className="flex min-h-0 flex-1">
        <section className="w-1/2 min-w-0 overflow-auto border-r border-slate-300 p-4">
          <EditorPanel />
        </section>
        <section className="w-1/2 min-w-0 overflow-auto p-4">
          <ResultsPanel />
        </section>
      </main>
    </div>
  );
}
