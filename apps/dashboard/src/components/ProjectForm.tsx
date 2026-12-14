import { useEffect, useState } from 'react';
import type { Project } from '../lib/types';
import { Button, Field, Modal, TextArea, TextInput } from './ui';

export interface ProjectFormValues {
  name: string;
  description: string;
  folderPath: string;
  techStack: string;
}

const empty: ProjectFormValues = { name: '', description: '', folderPath: '', techStack: '' };

export function ProjectForm({ open, project, busy, onClose, onSubmit }: {
  open: boolean;
  project?: Project | null;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (values: ProjectFormValues) => void | Promise<void>;
}) {
  const [values, setValues] = useState<ProjectFormValues>(empty);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setValues(project ? {
      name: project.name,
      description: project.description,
      folderPath: project.folderPath ?? '',
      techStack: project.techStack.join(', '),
    } : empty);
  }, [open, project]);

  const set = (key: keyof ProjectFormValues) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }));

  const submit = () => {
    if (!values.name.trim()) {
      setError('A project name is required.');
      return;
    }
    void onSubmit({
      ...values,
      name: values.name.trim(),
      description: values.description.trim(),
      folderPath: values.folderPath.trim(),
      techStack: values.techStack.trim(),
    });
  };

  return (
    <Modal
      open={open}
      title={project ? 'Edit project' : 'New project'}
      description="AgentMemory stores only what you write here. It does not read the folder."
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={submit}>{project ? 'Save changes' : 'Create project'}</Button>
        </>
      )}
    >
      <div className="form-stack">
        <Field label="Name" htmlFor="project-name" error={error || undefined}>
          <TextInput
            id="project-name"
            value={values.name}
            onChange={(event) => set('name')(event.target.value)}
            placeholder="AgentMemory"
            maxLength={120}
          />
        </Field>
        <Field label="Description" hint="A short summary of the project." htmlFor="project-description">
          <TextArea
            id="project-description"
            value={values.description}
            onChange={(event) => set('description')(event.target.value)}
            rows={3}
            maxLength={4000}
          />
        </Field>
        <Field
          label="Project folder"
          hint="Stored as text only. The dashboard never opens or scans this path."
          htmlFor="project-folder"
        >
          <TextInput
            id="project-folder"
            value={values.folderPath}
            onChange={(event) => set('folderPath')(event.target.value)}
            placeholder="C:\dev\my-project"
            maxLength={1000}
          />
        </Field>
        <Field label="Tech stack" hint="Separate items with commas." htmlFor="project-tech">
          <TextInput
            id="project-tech"
            value={values.techStack}
            onChange={(event) => set('techStack')(event.target.value)}
            placeholder="TypeScript, SQLite, Tauri"
          />
        </Field>
      </div>
    </Modal>
  );
}
