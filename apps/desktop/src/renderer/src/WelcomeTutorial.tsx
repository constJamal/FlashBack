import { useState } from 'react'

const steps = [
  { title: 'Choose a project', text: 'Open a disposable project folder for your first test. Flashback keeps checkpoints in its Windows vault.' },
  { title: 'Connect your agent', text: 'Choose Connect for Codex or Connect Claude Code when available. Review the hook changes and trust them in your agent. Make a small test edit, then use Test connection.' },
  { title: 'Review and undo', text: 'Open a recorded prompt and choose Undo this to review a preview. For local web apps, Keep this working lets you protect actions and review a Keep Both fix. Use test data because replays perform real actions.' }
]

export function tutorialSeen() {
  try { return localStorage.getItem('flashback.tutorialSeen') === 'yes' } catch { return false }
}

export function rememberTutorial() {
  try { localStorage.setItem('flashback.tutorialSeen', 'yes') } catch { /* Tutorial can be shown again. */ }
}

export function WelcomeTutorial({ close }: { close: () => void }) {
  const [step, setStep] = useState(0)
  return <section className="welcome-tutorial" aria-label="Welcome tutorial">
    <div aria-live="polite">
      <small>Step {step + 1} of {steps.length}</small>
      <h2>Welcome to Flashback</h2>
      <h3>{steps[step].title}</h3>
      <p>{steps[step].text}</p>
    </div>
    <div className="tutorial-actions">
      {step > 0 && <button className="quiet-button" onClick={() => setStep(step - 1)}>Back</button>}
      <button className="primary-button" onClick={() => step === steps.length - 1 ? close() : setStep(step + 1)}>
        {step === steps.length - 1 ? 'Finish tutorial' : 'Next step'}
      </button>
      <button className="quiet-button" onClick={close}>Skip tutorial</button>
    </div>
  </section>
}
