import * as React from 'react';
import { Admin, CustomRoutes, Resource } from 'react-admin';
import { Route } from 'react-router-dom';
import Layout from './Layout';
import Mfa from './Mfa';
import SignIn from './SignIn';
import { makeAuthProvider } from './lib/auth-provider';
import { makeDataProvider } from './lib/data-provider';
import { RESOURCES } from './resources';
import Overview from './tabs/Overview';
import { ZoneProvider } from './timezone';

// The admin console (admin module A1), on react-admin's default hash router:
// admin.convertlyft.example/app/admin#/… — one static page, no server route per screen.
const authProvider = makeAuthProvider();
const dataProvider = makeDataProvider();

export default function AdminApp() {
  return (
    <ZoneProvider>
      <Admin
        title="Convertlyft admin"
        authProvider={authProvider}
        dataProvider={dataProvider}
        loginPage={SignIn}
        layout={Layout}
        dashboard={Overview}
        requireAuth
        disableTelemetry
      >
        <CustomRoutes noLayout>
          <Route path="/mfa" element={<Mfa />} />
        </CustomRoutes>
        {RESOURCES.map((r) => (
          <Resource key={r.name} {...r} />
        ))}
      </Admin>
    </ZoneProvider>
  );
}
