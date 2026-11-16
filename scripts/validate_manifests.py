#!/usr/bin/env python3
"""Static YAML and Flux ownership checks; NOT a live K3s test."""
import pathlib,sys
try:import yaml
except ImportError:sys.exit('PyYAML required: python3 -m pip install -r requirements-dev.txt')
root=pathlib.Path(__file__).resolve().parents[1]
docs=[]
for folder in ['operators','state','application','flux']:
 for f in sorted((root/'k8s'/folder).glob('*.yaml')):
  for resource in yaml.safe_load_all(f.read_text()):
   if resource:docs.append((f,resource))
name=next(d['metadata']['name'] for f,d in docs if d.get('kind')=='Deployment')
def matching(kind,name=None):
 return [d for f,d in docs if d.get('kind')==kind and (name is None or d.get('metadata',{}).get('name')==name)]
assert matching('Cluster',name+'-postgres'), 'Missing CNPG cluster'
assert matching('HelmRelease','cloudnative-pg'), 'Missing optional shared operator template'
assert matching('Deployment',name), 'Missing dev deployment'
assert matching('NetworkPolicy',name+'-private-ingress'), 'Missing private ingress policy'
assert not matching('Ingress'), 'Prototype may not have public Ingress'
assert matching('NetworkPolicy',name+'-private-ingress')[0]['spec']['ingress']==[], 'Demo ingress must be denied'
flux=[r for f,r in docs if r.get('apiVersion')=='kustomize.toolkit.fluxcd.io/v1']
assert len(flux)==2, 'Only database and application stages must be application-owned'
stages={r['metadata']['name']:r for r in flux}
assert stages[name+'-database']['spec']['dependsOn']==[{'name':'platform-cloudnativepg'}]
assert stages[name+'-application']['spec']['dependsOn']==[{'name':name+'-database'}]
assert not any(k['spec'].get('path')=='./k8s/operators' for k in flux), 'Duplicate operator ownership'
app=matching('Deployment',name)[0]
spec=app['spec']['template']['spec']
assert spec['automountServiceAccountToken'] is False
container=spec['containers'][0]
assert container['imagePullPolicy']=='Never', 'Dev image must not pull publicly'
env={e['name']:e.get('value') for e in container['env']}
assert env['NODE_ENV']=='development' and env['DEMO_ALLOW_REMOTE']=='1', 'Explicit nonprod setup required'
assert not matching('Secret'), 'Never commit plaintext Kubernetes Secrets'
print(f'STATIC PASS: {name}; {len(docs)} parsed docs, one operator owner contract, private dev ingress. Live K3s/CNPG not tested.')
