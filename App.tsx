import 'react-native-gesture-handler';

import React from 'react';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { DatabaseProvider } from '@nozbe/watermelondb/react';

import ScannerScreen from './src/screens/ScannerScreen';
import DashboardScreen from './src/screens/DashboardScreen';
import SavedBatchesScreen from './src/screens/SavedBatchesScreen';
import { database } from './src/watermelon/database';

// ─── Navigation Type Map ──────────────────────────────────────────────────────

export type RootStackParamList = {
  Scanner: undefined;
  Dashboard: undefined;
  SavedBatches: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

// ─── Theme ────────────────────────────────────────────────────────────────────

const DarkNavTheme = {
  ...DefaultTheme,
  dark: true,
  colors: {
    ...DefaultTheme.colors,
    primary: '#3B82F6',
    background: '#0F172A',
    card: '#1E293B',
    text: '#F8FAFC',
    border: '#334155',
    notification: '#3B82F6',
  },
};

// ─── Root App ─────────────────────────────────────────────────────────────────

export default function App(): React.ReactElement {
  return (
    <NavigationContainer theme={DarkNavTheme}>
      <DatabaseProvider database={database}>
        <StatusBar style="light" />
        <Stack.Navigator
          initialRouteName="Scanner"
          screenOptions={{
            headerStyle: { backgroundColor: '#1E293B' },
            headerTintColor: '#F8FAFC',
            headerTitleStyle: { fontWeight: '700', fontSize: 17 },
            headerShadowVisible: false,
            animation: 'slide_from_right',
            contentStyle: { backgroundColor: '#0F172A' },
          }}
        >
          <Stack.Screen
            name="Scanner"
            component={ScannerScreen}
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="Dashboard"
            component={DashboardScreen}
            options={{
              title: 'Kiln Dashboard',
              headerShown: false,
            }}
          />
          <Stack.Screen
            name="SavedBatches"
            component={SavedBatchesScreen}
            options={{
              title: 'Saved Batches',
              headerShown: false,
            }}
          />
        </Stack.Navigator>
      </DatabaseProvider>
    </NavigationContainer>
  );
}
